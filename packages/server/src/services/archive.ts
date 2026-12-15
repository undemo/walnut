import { createWriteStream } from "node:fs";
import { mkdir, readdir, readFile, rename, rmdir } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { crc32 } from "node:zlib";
import { filePath, LeafError } from "@leaf/protocol";
import { type Entry, fromBufferPromise, type ZipFile } from "yauzl";
import { checkNames, checkSpelling, windows } from "../workspace/paths.ts";
import { checkSize } from "./images.ts";

function invalid(message: string): never {
	throw new LeafError("invalid_params", message);
}
function inspect(entry: Entry, seen: Set<string>) {
	const name = entry.fileName;
	const dir = name.endsWith("/");
	const type = (entry.externalFileAttributes >>> 16) & 0o170000;
	if (
		(dir && entry.uncompressedSize !== 0) ||
		entry.isEncrypted() ||
		(type && type !== (dir ? 0o040000 : 0o100000))
	)
		invalid("模板包含链接、特殊文件或加密条目");
	const path = dir ? name.slice(0, -1) : name;
	if (
		path.startsWith("__MACOSX/") ||
		path === "__MACOSX" ||
		/(^|\/)\.DS_Store$/.test(path)
	)
		return;
	const key = path.normalize().toLowerCase();
	checkNames(path);
	if (
		!filePath.safeParse(path).success ||
		path.split("/").length > 32 ||
		seen.has(key)
	)
		invalid("模板路径不安全或重名");
	seen.add(key);
	return path;
}

async function extract(
	zip: ZipFile,
	entry: Entry,
	dest: string,
	signal: AbortSignal,
) {
	const source = await zip.openReadStreamPromise(entry);
	let checksum = 0,
		size = 0;
	await pipeline(
		source,
		async function* (stream) {
			for await (const chunk of stream) {
				size += chunk.length;
				if (size > entry.uncompressedSize) invalid("模板解压长度异常");
				checksum = crc32(chunk, checksum);
				yield chunk;
			}
		},
		createWriteStream(dest, { flags: "wx" }),
		{ signal },
	);
	if (size !== entry.uncompressedSize || checksum !== entry.crc32)
		invalid("模板文件校验失败");
}

async function unpack(zip: ZipFile, dir: string, signal: AbortSignal) {
	if (zip.entryCount > 2000) invalid("模板最多 2000 项");
	const files: string[] = [],
		seen = new Set<string>();
	const names = new Map<string, string>();
	let total = 0;
	for await (const entry of zip.eachEntry()) {
		signal.throwIfAborted();
		const path = inspect(entry, seen);
		if (!path) continue;
		if (windows) checkSpelling(names, path);
		checkSize(entry.uncompressedSize);
		total += entry.uncompressedSize;
		if (total > 200 * 1024 * 1024) invalid("模板解压总量超过 200 MiB");
		const dest = join(dir, path);
		if (entry.fileName.endsWith("/")) {
			await mkdir(dest, { recursive: true });
			continue;
		}
		await mkdir(dirname(dest), { recursive: true });
		await extract(zip, entry, dest, signal);
		files.push(path);
	}
	return files;
}

async function promote(root: string, entry: string) {
	const folder = join(root, dirname(entry));
	if (dirname(entry) !== ".") {
		const occupied = new Set(
			(await readdir(root)).map((n) => n.normalize().toLowerCase()),
		);
		for (const name of await readdir(folder)) {
			if (occupied.has(name.normalize().toLowerCase()))
				invalid("主文件所在目录与上层有同名文件，请单独打包该文件夹");
			await rename(join(folder, name), join(root, name));
		}
		await rmdir(folder);
	}
	const name = basename(entry);
	if (windows && name !== "main.tex" && name.toLowerCase() === "main.tex")
		invalid("请将项目主文件改名为 main.tex");
	if (name !== "main.tex") {
		if (
			(await readdir(root)).some(
				(p) => p.toLowerCase() === "main.tex" && p !== name,
			)
		)
			invalid("已有 main.tex，无法安全改名");
		await rename(join(root, name), join(root, "main.tex"));
	}
}
/** Strip common wrapper directories without rewriting any template source. */
export async function importArchive(
	bytes: Buffer,
	dir: string,
	choice: string | null,
	signal: AbortSignal,
) {
	let files: string[];
	try {
		const zip = await fromBufferPromise(bytes, { strictFileNames: true });
		try {
			files = await unpack(zip, dir, signal);
		} finally {
			zip.close();
		}
	} catch (error) {
		if (error instanceof LeafError) throw error;
		invalid("ZIP 损坏、路径不安全或压缩格式不支持");
	}
	let root = dir;
	while (
		files[0]?.includes("/") &&
		files.every((p) => p.split("/")[0] === files[0]?.split("/")[0])
	) {
		const prefix = files[0].slice(0, files[0].indexOf("/") + 1);
		root = join(root, prefix);
		files = files.map((p) => p.slice(prefix.length));
	}
	const entries: string[] = [];
	for (const path of files) {
		if (!/\.tex$/i.test(path)) continue;
		const source = await readFile(join(root, path), "utf8");
		if (/\\document(?:class|style)\s*[[{]/.test(source.replace(/%.*/g, "")))
			entries.push(path);
	}
	if (!entries.length) invalid("未找到包含文档类声明的 .tex 主文件");
	if (choice && !entries.includes(choice)) invalid("主文件不在模板候选中");
	const entry =
		choice ??
		(entries.includes("main.tex")
			? "main.tex"
			: entries.length === 1
				? entries[0]
				: undefined);
	if (!entry) return { entries };
	await promote(root, entry);
	return { root };
}
