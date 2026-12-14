import type { IncomingMessage, ServerResponse } from "node:http";
import {
	LeafError,
	labelChange,
	projectId,
	projectName,
	projectTags,
} from "@leaf/protocol";
import { ZodError, z } from "zod";
import type { Library } from "../services/library.ts";
import { uploadBody } from "./assets.ts";
import { json, reply } from "./reply.ts";

const named = z.strictObject({ name: projectName });
async function body(req: IncomingMessage): Promise<unknown> {
	if (req.headers["content-type"] !== "application/json")
		throw new LeafError("invalid_params", "请提交 JSON");
	let text = "";
	req.setEncoding("utf8");
	for await (const chunk of req.iterator({ destroyOnReturn: false })) {
		text += chunk;
		if (text.length > 2048) throw new LeafError("invalid_params", "请求过长");
	}
	return JSON.parse(text);
}

export async function libraryRequest(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	library: Library,
) {
	const path = url.pathname;
	res.setHeader("Cache-Control", "no-store");
	try {
		if (path === "/projects/zip" && req.method === "POST") {
			const name = projectName.parse(url.searchParams.get("name"));
			const controller = new AbortController();
			res.once("close", () => controller.abort());
			const result = await library.importZip(
				name,
				await uploadBody(req),
				url.searchParams.get("entry"),
				controller.signal,
			);
			return json(res, "entries" in result ? 200 : 201, result);
		}
		if (path === "/projects/labels" && req.method === "PUT")
			return json(res, 200, library.labels(labelChange.parse(await body(req))));
		if (path === "/projects/models" && req.method === "GET")
			return json(res, 200, await library.models());
		if (path === "/projects" && req.method === "POST") {
			const { name } = named.parse(await body(req));
			return json(res, 201, library.create(name));
		}
		if (path === "/projects" && req.method === "GET")
			return json(res, 200, library.list());
		const match = /^\/projects\/([a-f0-9]{32})\/(tags|cover|name)$/.exec(path);
		if (!match) return reply(res, 404, "无此资源");
		const id = projectId.parse(match[1]);
		if (match[2] === "name" && req.method === "PUT")
			return json(
				res,
				200,
				await library.rename(id, named.parse(await body(req)).name),
			);
		if (match[2] === "tags" && req.method === "PUT")
			return json(
				res,
				200,
				library.tags(id, projectTags.parse(await body(req))),
			);
		if (match[2] === "cover" && req.method === "GET") {
			// 项目没改时浏览器复用缓存的封面，服务器只回 304。
			const tag = `"${library.covers.stamp(id)}"`;
			const cacheable = () => {
				res.setHeader("Cache-Control", "private, no-cache");
				res.setHeader("ETag", tag);
			};
			if (req.headers["if-none-match"] === tag) {
				cacheable();
				res.statusCode = 304;
				return res.end();
			}
			const controller = new AbortController();
			res.once("close", () => controller.abort());
			const { pages, image } = await library.covers.get(id, controller.signal);
			res.setHeader("X-Page-Count", pages);
			cacheable();
			return reply(res, 200, image, "image/png");
		}
		return reply(res, 405, "请求方式无效");
	} catch (error) {
		req.resume();
		if (error instanceof ZodError || error instanceof SyntaxError)
			return reply(res, 400, "项目名称、模板或标签无效");
		if (error instanceof LeafError) {
			const status =
				error.code === "asset_too_large"
					? 413
					: error.code === "file_exists" || error.code === "version_conflict"
						? 409
						: error.code === "file_unavailable"
							? 404
							: 400;
			return reply(res, status, error.message);
		}
		throw error;
	}
}
