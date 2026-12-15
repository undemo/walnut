import { lstatSync, readdirSync } from "node:fs";
import { dirname, extname } from "node:path";
import {
	type FilePath,
	filePath,
	LeafError,
	type Params,
	texPath,
} from "@leaf/protocol";
import { type Batch, expected, target, vacant } from "../workspace/batch.ts";
import { directoryVersion, editable } from "../workspace/files.ts";
import { pathKey } from "../workspace/paths.ts";
import type { Workspace } from "../workspace/workspace.ts";
import type { BilingualService } from "./bilingual/service.ts";
import { align, remap, shadow, write } from "./bilingual/storage.ts";
import type { HistoryService } from "./history.ts";
import { assetLimit } from "./images.ts";

export function destination(root: string, path: FilePath) {
	const parent = dirname(target(root, path));
	if (!lstatSync(parent, { throwIfNoEntry: false })?.isDirectory())
		throw new LeafError("file_unavailable", "目标目录不存在");
	vacant(root, path);
}
function removal(ws: Workspace, path: FilePath, to?: FilePath) {
	if (ws.isOpen(path)) ws.save(path);
	const stamp = expected(ws.root, path);
	if (!stamp) throw new LeafError("file_unavailable", "文件不存在");
	if (to) vacant(ws.root, to);
	return { path, executable: false, expected: stamp, ...(to ? { to } : {}) };
}
function collect(ws: Workspace, batch: Batch, path: FilePath, to?: FilePath) {
	const full = target(ws.root, path),
		stat = lstatSync(full, { bigint: true, throwIfNoEntry: false });
	if (stat?.isFile()) {
		if (!to && stat.size > assetLimit)
			throw new LeafError(
				"history_too_large",
				"文件超过 50 MiB，无法为删除创建快照",
			);
		if (
			to &&
			extname(to).toLowerCase() !== extname(path).toLowerCase() &&
			!(editable(path) && editable(to))
		)
			throw new LeafError("type_mismatch", "重命名请保留原文件扩展名");
		batch.writes.push(removal(ws, path, to));
		return;
	}
	if (!stat?.isDirectory())
		throw new LeafError("file_unavailable", "只支持普通文件和目录");
	batch.folders ??= { create: [], remove: new Map() };
	if (to) batch.folders.create.push({ from: path, to });
	for (const name of readdirSync(full)) {
		const p = filePath.safeParse(`${path}/${name}`);
		if (!p.success)
			throw new LeafError("path_outside_project", "目录含隐藏文件或保留路径");
		collect(ws, batch, p.data, to && filePath.parse(`${to}/${name}`));
	}
	batch.folders.remove.set(
		path,
		directoryVersion(lstatSync(full, { bigint: true })),
	);
}

async function paired(
	ws: Workspace,
	bilingual: BilingualService,
	writes: Batch["writes"],
) {
	const sources = writes.filter((w) => texPath.safeParse(w.path).success);
	if (!sources.length) return false;
	const table = await bilingual.fileTable();
	if (!table) return false;
	const pairs = sources.filter((w) => table.files[filePath.parse(w.path)]);
	if (!pairs.length) return false;
	if (pairs.some((w) => w.to && !texPath.safeParse(w.to).success))
		throw new LeafError(
			"type_mismatch",
			"该文件已配对中文影子文档，改名请保留 .tex 扩展名",
		);
	const next = {
		...table,
		files: { ...table.files },
		groups: { ...table.groups },
	};
	remap(next, pairs);
	for (const w of pairs)
		writes.push(
			removal(ws, shadow(filePath.parse(w.path)), w.to && shadow(w.to)),
		);
	writes.push(write(align, JSON.stringify(next), expected(ws.root, align)));
	return true;
}

/** Prepare one user batch for the visible subtree and its registered translations. */
export class FileService {
	private ws: Workspace;
	private bilingual: BilingualService;
	private history: HistoryService;
	constructor(
		ws: Workspace,
		history: HistoryService,
		bilingual: BilingualService,
	) {
		this.ws = ws;
		this.history = history;
		this.bilingual = bilingual;
	}
	async create({ path, kind }: Params<"fs.create">) {
		const ws = this.ws;
		destination(ws.root, path);
		const batch: Batch = { revision: ws.revision, before: null, writes: [] };
		if (kind === "directory")
			batch.folders = { create: [{ to: path }], remove: new Map() };
		else {
			if (!editable(path))
				throw new LeafError(
					"type_mismatch",
					"请使用 tex、bib、sty、cls 或 txt 扩展名",
				);
			batch.writes.push(write(path, ""));
		}
		await ws.apply("user", batch);
		return {};
	}
	async change(path: FilePath, to?: FilePath) {
		const ws = this.ws;
		const key = pathKey(path);
		if (key === ws.mainFile)
			throw new LeafError("main_protected", "主文件不能移动、改名或删除");
		if (to) {
			if (pathKey(to) === key || pathKey(to).startsWith(`${key}/`))
				throw new LeafError("invalid_move", "不能移动到自身或子目录");
			destination(ws.root, to);
		}
		ws.scan("poll");
		const batch: Batch = { revision: ws.revision, before: null, writes: [] };
		collect(ws, batch, path, to);
		const dual = await paired(ws, this.bilingual, batch.writes);
		const paths = batch.writes.flatMap((w) =>
			w.to ? [w.path, w.to] : [w.path],
		);
		if (!to && paths.length)
			batch.before = await this.history.snapshot("idle", paths);
		else if (dual) await this.history.checkPaths(paths);
		await ws.apply("user", batch);
		return { before: batch.before };
	}
}
