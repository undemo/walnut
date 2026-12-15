import type { BigIntStats } from "node:fs";
import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import {
	documentPath,
	type FileEntry,
	type FilePath,
	filePath,
	LeafError,
} from "@leaf/protocol";
import { checkedPath, logicalPath, validName, windows } from "./paths.ts";

export function sourcePath(root: string, path: FilePath) {
	const full = resolve(root, path);
	if (logicalPath(root, full) !== path)
		throw new LeafError("path_outside_project", "路径超出项目");
	if (windows) checkedPath(root, documentPath.parse(path));
	if (
		!lstatSync(full, { throwIfNoEntry: false })?.isFile() ||
		(!windows && realpathSync(full) !== full)
	)
		throw new LeafError("file_unavailable", "文件不可用");
	return full;
}
export function editable(path: string) {
	return /\.(tex|bib|sty|cls|txt)$/i.test(path);
}
/** Track files and metadata without following symbolic links. */
export function inventory(root: string, dirs: Set<FilePath>) {
	const files = new Map<FilePath, string>();
	let modified = 0;
	function walk(dir: string) {
		for (const item of readdirSync(dir, { withFileTypes: true })) {
			if (dir === root && item.name === ".leaf" && item.isDirectory()) {
				walk(join(root, item.name));
				continue;
			}
			if (dir === join(root, ".leaf") && item.name !== "zh") continue;
			if (
				item.name.startsWith(".") ||
				item.name === "node_modules" ||
				!validName(item.name)
			)
				continue;
			const full = join(dir, item.name);
			if (item.isDirectory()) {
				if (lstatSync(join(full, ".git"), { throwIfNoEntry: false })) continue;
				const p = filePath.safeParse(logicalPath(root, full));
				if (p.success) dirs.add(p.data);
				walk(full);
				continue;
			}
			if (!item.isFile()) continue;
			const name = documentPath.safeParse(logicalPath(root, full));
			const stat = statSync(full, { bigint: true, throwIfNoEntry: false });
			if (name.success && stat) {
				files.set(name.data, fingerprint(stat));
				modified = Math.max(modified, Number(stat.mtimeMs));
			}
		}
	}
	walk(root);
	return { files, modified };
}
export function entry(path: FilePath): FileEntry {
	const preview = /\.(png|jpe?g|gif|webp)$/i.test(path)
		? "image"
		: /\.pdf$/i.test(path)
			? "pdf"
			: undefined;
	return { path, editable: editable(path), preview };
}
export function saveFailure(error: unknown) {
	if (
		!(error instanceof Error) ||
		!("code" in error) ||
		error instanceof LeafError
	)
		return error;
	const reason =
		error.code === "ENOSPC"
			? "磁盘空间不足"
			: error.code === "EACCES" || error.code === "EPERM"
				? "没有写入权限"
				: error.code === "EROFS"
					? "文件系统只读"
					: String(error.code);
	return new LeafError("file_unavailable", reason);
}
/** NativeHistory restore plans use file index, write time, size and change time. */
export function fingerprint(stat: BigIntStats, includeChange = windows) {
	const ino = windows ? BigInt.asUintN(64, stat.ino) : stat.ino;
	const stamp = `${ino}/${stat.mtimeNs}/${stat.size}`;
	return includeChange ? `${stamp}/${stat.ctimeNs}` : stamp;
}
export function directoryVersion(stat: BigIntStats) {
	return windows ? fingerprint(stat) : stat.ctimeNs;
}
