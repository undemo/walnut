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
import { validName } from "../workspace/paths.ts";
import { uploadBody } from "./assets.ts";
import { body, json, reply } from "./reply.ts";

const nameSchema = z
	.string()
	.refine(validName)
	.pipe(projectName)
	.refine(validName);
const named = z.strictObject({ name: nameSchema });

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
			const name = nameSchema.nullable().parse(url.searchParams.get("name"));
			const controller = new AbortController();
			res.once("close", () => controller.abort());
			const result = await library.importZip(
				name,
				await uploadBody(req),
				url.searchParams.get("entry"),
				controller.signal,
			);
			if ("items" in result)
				res.once("close", () => {
					if (!res.writableFinished) library.discard(result.id);
				});
			return json(res, "template" in result ? 201 : 200, result);
		}
		if (
			path === "/projects/zip" &&
			(req.method === "PUT" || req.method === "DELETE")
		) {
			const id = z.uuid().parse(url.searchParams.get("id"));
			if (req.method === "PUT")
				return json(
					res,
					201,
					await library.createZip(named.parse(await body(req)).name, id),
				);
			library.discard(id);
			return json(res, 200, {});
		}
		if (path === "/projects/labels" && req.method === "PUT")
			return json(res, 200, library.labels(labelChange.parse(await body(req))));
		if (path === "/projects/models" && req.method === "GET")
			return json(res, 200, await library.models());
		if (path === "/projects" && req.method === "POST") {
			const { name } = named.parse(await body(req));
			return json(res, 201, await library.create(name));
		}
		if (path === "/projects" && req.method === "GET")
			return json(res, 200, library.list());
		if (req.method === "DELETE" && /^\/projects\/[a-f0-9]{32}$/.test(path)) {
			await library.delete(projectId.parse(path.slice(10)));
			return json(res, 200, {});
		}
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
			const controller = new AbortController();
			res.once("close", () => controller.abort());
			const { stamp, pages, image } = await library.covers.get(
				id,
				controller.signal,
			);
			// During refresh the response still describes the previous cover.
			const tag = `"${stamp}"`;
			res.setHeader("Cache-Control", "private, no-cache");
			res.setHeader("ETag", tag);
			if (req.headers["if-none-match"] === tag) {
				res.statusCode = 304;
				return res.end();
			}
			res.setHeader("X-Page-Count", pages);
			return reply(res, 200, Buffer.from(image, "base64"), "image/png");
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
