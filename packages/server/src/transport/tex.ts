import type { IncomingMessage, ServerResponse } from "node:http";
import { installTex, LeafError, removeTex, texCategory } from "@leaf/protocol";
import { ZodError } from "zod";
import type { TexService } from "../services/tex/service.ts";
import { body, json, reply } from "./reply.ts";

export async function texRequest(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	tex: TexService,
) {
	res.setHeader("Cache-Control", "no-store");
	try {
		if (req.method === "GET" && url.pathname === "/tex") {
			const category = url.searchParams.get("category");
			return json(
				res,
				200,
				await tex.list(
					category === null ? undefined : texCategory.parse(category),
				),
			);
		}
		if (req.method === "GET" && url.pathname === "/tex/downloads")
			return json(res, 200, tex.downloads);
		if (req.method === "POST" && url.pathname === "/tex/install") {
			const { name } = installTex.parse(await body(req));
			await tex.install(name);
			return json(res, 200, {});
		}
		if (req.method === "POST" && url.pathname === "/tex/remove") {
			const { name, confirmation } = removeTex.parse(await body(req));
			return json(res, 200, await tex.remove(name, confirmation));
		}
		return reply(res, 404, "无此资源");
	} catch (err) {
		req.resume();
		if (err instanceof SyntaxError || err instanceof ZodError)
			return reply(res, 400, "资源请求无效");
		if (err instanceof LeafError) return reply(res, 400, err.message);
		throw err;
	}
}
