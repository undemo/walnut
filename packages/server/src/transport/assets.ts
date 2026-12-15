import { randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { pipeline } from "node:stream/promises";
import { filePath, LeafError } from "@leaf/protocol";
import type { Logger } from "pino";
import { ZodError, z } from "zod";
import type { AssetService } from "../services/assets.ts";
import { checkSize, pdfCount, preview, readImage } from "../services/images.ts";
import { sourcePath } from "../workspace/files.ts";
import { checkNames } from "../workspace/paths.ts";
import type { Workspace } from "../workspace/workspace.ts";
import { json } from "./reply.ts";

const query = z.object({
	name: filePath.refine((p) => !p.includes("/")),
	dir: z.union([filePath, z.literal("")]).nullable(),
});
export async function uploadBody(req: IncomingMessage) {
	if (req.headers["content-type"] !== "application/octet-stream")
		throw new LeafError("type_mismatch", "需要原始文件");
	checkSize(Number(req.headers["content-length"]));
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req.iterator({ destroyOnReturn: false })) {
		size += chunk.length;
		checkSize(size);
		chunks.push(chunk);
	}
	return Buffer.concat(chunks, size);
}
const status = new Map<string, number>([
	["invalid_params", 400],
	["path_outside_project", 400],
	["file_unavailable", 404],
	["version_conflict", 409],
	["file_exists", 409],
	["asset_too_large", 413],
	["type_mismatch", 415],
	["conversion_failed", 422],
]);
async function projectFile(ws: Workspace, url: URL, res: ServerResponse) {
	const path = filePath.safeParse(url.searchParams.get("path")).data;
	if (!path || !ws.list().some((f) => f.path === path))
		throw new LeafError("file_unavailable", "文件不可用");
	const full = sourcePath(ws.root, path);
	if (url.searchParams.get("preview") === "1") {
		const input = await readImage(full);
		if (url.searchParams.has("count") && /\.pdf$/i.test(path))
			return json(res, 200, { pages: await pdfCount(input) });
		const page = z.coerce
			.number()
			.int()
			.positive()
			.parse(url.searchParams.get("page") ?? 1);
		const { mime, bytes } = await preview(path, input, undefined, page);
		res.writeHead(200, { "Content-Type": mime });
		res.end(bytes);
		return;
	}
	const image = /\.(png|jpe?g|gif|webp)$/i.exec(path)?.[1]?.toLowerCase();
	res.setHeader(
		"Content-Type",
		image
			? `image/${image === "jpg" ? "jpeg" : image}`
			: "application/octet-stream",
	);
	if (!image)
		res.setHeader(
			"Content-Disposition",
			`attachment; filename*=UTF-8''${encodeURIComponent(path.split("/").at(-1) ?? "file")}`,
		);
	await pipeline(createReadStream(full), res);
}
export async function assetRequest(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	ws: Workspace,
	assets: AssetService,
	log: Logger,
) {
	res.setHeader("Cache-Control", "no-store");
	res.setHeader("X-Content-Type-Options", "nosniff");
	res.setHeader("Referrer-Policy", "no-referrer");
	try {
		if (req.method === "POST") {
			const { name, dir } = query.parse({
				name: url.searchParams.get("name"),
				dir: url.searchParams.get("dir"),
			});
			checkNames(dir ? `${dir}/${name}` : name);
			json(res, 201, await assets.upload(name, dir, await uploadBody(req)));
		} else await projectFile(ws, url, res);
	} catch (error) {
		if (res.destroyed) return;
		req.resume();
		failure(res, log, error);
	}
}
function failure(res: ServerResponse, log: Logger, error: unknown) {
	if (error instanceof ZodError)
		return json(res, 400, {
			code: "invalid_params",
			message: "文件名或路径无效",
		});
	if (error instanceof LeafError) {
		const { code, message, recovery } = error;
		return json(res, status.get(code) ?? 500, { code, message, recovery });
	}
	const traceId = randomUUID();
	log.error({ traceId, err: error }, "asset");
	json(res, 500, {
		code: "internal_error",
		message: "附件处理失败",
		traceId,
	});
}
