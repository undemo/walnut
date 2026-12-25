import { readFile } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, resolve } from "node:path";
import type { Logger } from "pino";
import type { AccountsService } from "../services/accounts.ts";
import type { AssetService } from "../services/assets.ts";
import type { Library } from "../services/library.ts";
import type { PreviewService } from "../services/preview.ts";
import type { TexService } from "../services/tex/service.ts";
import { wordDocument } from "../services/word.ts";
import type { Workspace } from "../workspace/workspace.ts";
import { accountRequest } from "./accounts.ts";
import { assetRequest } from "./assets.ts";
import { libraryRequest } from "./library.ts";
import { reply } from "./reply.ts";
import { texRequest } from "./tex.ts";

const webDir =
	process.env.LEAF_WEB_DIR ??
	(process.platform === "win32"
		? resolve("out/win/stage/web")
		: "/build/leaf-web");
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
	// 浏览器取消（页面滚出视野）后，排队中的编码直接跳过。
	const controller = new AbortController();
	res.once("close", () => {
		if (!res.writableFinished) controller.abort();
	});
	const start = performance.now();
	let data: Buffer;
	try {
		data = await preview.render(hash, scale, controller.signal);
	} catch (error) {
		if (controller.signal.aborted) return;
		throw error;
	}
	log.debug({ hash, renderMs: performance.now() - start }, "page");
	res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
	reply(res, 200, data, "image/png");
}
export function httpHandler(
	access: Access,
	log: Logger,
	project: (url: URL) => Promise<
		| {
				workspace: Workspace;
				assets: AssetService;
				preview: PreviewService;
				translated: PreviewService | undefined;
				hold: () => () => void;
		  }
		| undefined
	>,
	accounts: AccountsService,
	tex: TexService,
	library?: Library,
) {
	const exporting = new Set<Workspace>();
	return async (req: IncomingMessage, res: ServerResponse) => {
		let release: (() => void) | undefined;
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
			if (req.method === "GET" && (await serveStatic(url, res, asset, cookie)))
				return;
			if (url.pathname === "/accounts" || url.pathname.startsWith("/accounts/"))
				return await accountRequest(req, res, url, accounts);
			if (url.pathname === "/tex" || url.pathname.startsWith("/tex/"))
				return await texRequest(req, res, url, tex);
			if (
				library &&
				(url.pathname === "/projects" || url.pathname.startsWith("/projects/"))
			)
				return await libraryRequest(req, res, url, library);
			const current = await project(url);
			if (!current) return reply(res, 404, "项目不存在");
			release = current.hold();
			const { workspace, assets } = current;
			const preview =
				url.searchParams.get("translated") === "1"
					? current.translated
					: current.preview;
			if (!preview) return reply(res, 404, "译稿未打开");
			if (
				(req.method === "POST" && url.pathname === "/assets") ||
				(req.method === "GET" && url.pathname === "/file")
			)
				return await assetRequest(req, res, url, workspace, assets, log);
			if (req.method !== "GET") return reply(res, 405, "Method not allowed");
			if (url.pathname === "/docx") {
				res.setHeader("Cache-Control", "no-store");
				if (exporting.has(workspace))
					return reply(res, 409, "该项目正在导出 Word，请稍后重试");
				exporting.add(workspace);
				const controller = new AbortController();
				const timeout = setTimeout(() => {
					controller.abort();
					if (!res.destroyed) reply(res, 504, "Word 导出超时，请稍后重试");
				}, 60_000);
				res.once("close", () => controller.abort());
				try {
					const data = await wordDocument(
						preview.manuscript,
						tex,
						controller.signal,
					);
					if (controller.signal.aborted) return;
					const name = preview === current.preview ? "main" : "translation";
					res.setHeader(
						"Content-Disposition",
						`attachment; filename="${name}.docx"`,
					);
					return reply(
						res,
						200,
						data,
						"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
					);
				} catch (err) {
					if (!controller.signal.aborted) {
						log.error({ err }, "word.export");
						reply(res, 500, "Word 导出失败，请检查源文件后重试");
					}
					return;
				} finally {
					clearTimeout(timeout);
					exporting.delete(workspace);
				}
			}
			if (url.pathname === "/pdf") {
				res.setHeader("Cache-Control", "no-store");
				const data = await preview.pdf(
					Number(url.searchParams.get("revision")),
				);
				if (!data) return reply(res, 409, "当前修订的 PDF 尚未就绪");
				res.setHeader("Content-Disposition", 'attachment; filename="main.pdf"');
				return reply(res, 200, data, "application/pdf");
			}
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
		} finally {
			release?.();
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
			await readFile(join(webDir, "index.html")),
			"text/html; charset=utf-8",
		);
		return true;
	}
	if (asset) {
		// 构建产物文件名带内容哈希，可永久缓存。
		res.setHeader("Cache-Control", "private, max-age=31536000, immutable");
		reply(
			res,
			200,
			await readFile(join(webDir, url.pathname)),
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
