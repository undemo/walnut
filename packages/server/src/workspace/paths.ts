import { lstatSync, readdirSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { LeafError } from "@leaf/protocol";

export const windows = process.platform === "win32";

export function pathKey(path: string) {
	return windows ? path.toLowerCase() : path;
}

export function projectRoot(root: string) {
	return windows ? realpathSync.native(root) : realpathSync(root);
}

export function matchesRoot(root: string, input: string) {
	if (!windows) return resolve(input) === root;
	if (/^(?:[\\/]{2}[?.][\\/]|[a-z]:(?![\\/]))/i.test(input)) return false;
	return (
		relative(root, resolve(input)) === "" &&
		relative(root, projectRoot(input)) === ""
	);
}

/** Only paths obtained from the host filesystem use native separators. */
export function logicalPath(root: string, full: string) {
	const path = relative(root, full);
	if (!path || isAbsolute(path) || path.split(sep, 1)[0] === "..")
		throw new LeafError("path_outside_project", "路径超出项目");
	return path.split(sep).join("/");
}

const device = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³]) *(?:\.|$)/i;
export function validName(name: string) {
	return (
		!windows ||
		(!/[<>:"/\\|?*\p{Cc}]|[. ]$/u.test(name) &&
			!device.test(name) &&
			name.toLowerCase() !== "node_modules")
	);
}

export function checkNames(path: string) {
	if (
		windows &&
		(!path.split("/").every(validName) ||
			/^\.leaf\/(?:cache|sessions)(?:\/|$)/i.test(path))
	)
		throw new LeafError("invalid_params", "Windows 文件名无效或路径已保留");
}

/** An implicit parent directory has one spelling across the whole import. */
export function checkSpelling(names: Map<string, string>, path: string) {
	let prefix = "";
	for (const part of path.split("/")) {
		prefix += `/${part}`;
		const key = prefix.toLowerCase();
		if (names.has(key) && names.get(key) !== prefix)
			throw new LeafError("invalid_params", "路径存在大小写冲突");
		names.set(key, prefix);
	}
}

/** Existing NTFS entries must use their directory spelling, including parents. */
export function checkedPath(root: string, path: string) {
	checkNames(path);
	const parts = path.split("/");
	let dir = root;
	for (const [i, part] of parts.entries()) {
		const last = i === parts.length - 1;
		if (last && !windows) break;
		const full = join(dir, part);
		const info = lstatSync(full, { throwIfNoEntry: false });
		if (!info) break;
		if (windows && !readdirSync(dir).includes(part))
			throw new LeafError(
				"file_unavailable",
				"请使用磁盘上的原始文件名和大小写",
			);
		if (
			!last &&
			(!info.isDirectory() ||
				(!windows && realpathSync(full) !== full) ||
				lstatSync(join(full, ".git"), { throwIfNoEntry: false }))
		)
			throw new LeafError("path_outside_project", "文件不在当前项目");
		dir = full;
	}
	return join(root, path);
}
