import type { BigIntStats } from "node:fs";
import { lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { documentPath, type FilePath, LeafError } from "@leaf/protocol";
export function sourcePath(root: string, path: FilePath) {
	const full = resolve(root, path);
	if (relative(root, full) !== path)
		throw new LeafError("path_outside_project", "路径超出项目");
	if (
		!lstatSync(full, { throwIfNoEntry: false })?.isFile() ||
		realpathSync(full) !== full
	)
		throw new LeafError("file_unavailable", "文件不可用");
	return full;
}
export function editable(path: string) {
	return /\.(tex|bib|sty|cls|txt)$/i.test(path);
}
/** Track files and metadata without following symbolic links. */
export function inventory(root: string) {
	const files = new Map<FilePath, string>();
	function walk(dir: string) {
		for (const item of readdirSync(dir, { withFileTypes: true })) {
			if (dir === root && item.name === ".leaf" && item.isDirectory()) {
				walk(join(root, item.name));
				continue;
			}
			if (dir === join(root, ".leaf") && item.name !== "zh") continue;
			if (item.name.startsWith(".") || item.name === "node_modules") continue;
			const full = join(dir, item.name);
			if (item.isDirectory()) {
				walk(full);
				continue;
			}
			if (!item.isFile()) continue;
			const name = documentPath.safeParse(relative(root, full));
			const stat = statSync(full, { bigint: true, throwIfNoEntry: false });
			if (name.success && stat) files.set(name.data, fingerprint(stat));
		}
	}
	walk(root);
	return files;
}
export function fingerprint(stat: BigIntStats) {
	return `${stat.ino}/${stat.mtimeNs}/${stat.size}`;
}
