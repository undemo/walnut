import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Logger } from "pino";
import { AssetService } from "../services/assets.ts";
import type { PreviewService } from "../services/preview.ts";
import type { Workspace } from "../workspace/workspace.ts";
import { assetRequest } from "./assets.ts";
export interface Access {
	token: string;
	origin: string;
}
function sameOrigin(req: IncomingMessage, access: Access) {
	return (
		req.headers.host === new URL(access.origin).host &&
		(!req.headers.origin || req.headers.origin === access.origin)
	);
}
export function allowed(req: IncomingMessage, url: URL, access: Access) {
	return (
		sameOrigin(req, access) && url.searchParams.get("token") === access.token
	);
}
function reply(
	res: ServerResponse,
	code: number,
	body: string | Buffer,
	type = "text/plain",
) {
	res.writeHead(code, {
		"Content-Type": type,
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy": "no-referrer",
	});
	res.end(body);
}
async function pageImage(
	url: URL,
	res: ServerResponse,
	preview: PreviewService,
	log: Logger,
) {
	const hash = /^\/pages\/([a-f0-9]{32})\.png$/.exec(url.pathname)?.[1];
	const scale = Number(url.searchParams.get("scale") ?? 1);
	if (!hash || !Number.isFinite(scale) || scale <= 0 || scale > 3) {
		reply(res, 404, "Unknown page");
		return;
	}
	const start = performance.now(),
		data = await preview.render(hash, scale);
	log.debug({ hash, renderMs: performance.now() - start }, "page");
	res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
	reply(res, 200, data, "image/png");
}
export function httpHandler(
	access: Access,
	preview: PreviewService,
	log: Logger,
	workspace: Workspace,
) {
	const assets = new AssetService(workspace);
	return async (req: IncomingMessage, res: ServerResponse) => {
		try {
			const url = new URL(req.url ?? "/", access.origin),
				asset = /^\/assets\/[\w.-]+\.(js|css|woff2?|ttf)$/.exec(url.pathname);
			const cookie = `leaf_${new URL(access.origin).port}=${access.token}`;
			const authorized =
				allowed(req, url, access) ||
				(asset &&
					sameOrigin(req, access) &&
					req.headers.cookie?.split("; ").includes(cookie));
			if (!authorized) return reply(res, 403, "需要启动令牌");
			if (
				(req.method === "POST" && url.pathname === "/assets") ||
				(req.method === "GET" && url.pathname === "/file")
			)
				return await assetRequest(req, res, url, workspace, assets, log);
			if (req.method !== "GET") return reply(res, 405, "Method not allowed");
			if (await serveStatic(url, res, asset, cookie)) return;
			const id = /^\/snapshots\/([a-f0-9-]+)\.png$/.exec(url.pathname)?.[1];
			if (id) {
				res.setHeader("Cache-Control", "no-store");
				reply(res, 200, await preview.locations.render(id), "image/png");
				return;
			}
			await pageImage(url, res, preview, log);
		} catch (err) {
			if (res.destroyed) return;
			log.error({ err }, "HTTP request failed");
			reply(res, 404, "资源不可用");
		}
	};
}

async function serveStatic(
	url: URL,
	res: ServerResponse,
	asset: RegExpExecArray | null,
	cookie: string,
) {
	if (url.pathname === "/") {
		res.setHeader(
			"Set-Cookie",
			`${cookie}; Path=/assets/; SameSite=Strict; HttpOnly`,
		);
		res.setHeader("Cache-Control", "no-store");
		reply(
			res,
			200,
			await readFile("/build/leaf-web/index.html"),
			"text/html; charset=utf-8",
		);
		return true;
	}
	if (asset) {
		reply(
			res,
			200,
			await readFile(`/build/leaf-web${url.pathname}`),
			assetType(asset[1]),
		);
		return true;
	}

	return false;
}

function assetType(extension: string | undefined) {
	if (extension === "css") return "text/css";
	if (extension === "js") return "text/javascript";
	return `font/${extension}`;
}
