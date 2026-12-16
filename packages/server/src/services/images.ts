import { isUtf8 } from "node:buffer";
import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { mkdtemp, open, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { LeafError } from "@leaf/protocol";
import type { ImageInfo } from "@leaf/workspace-port";
import { editable } from "../workspace/files.ts";
import { windows } from "../workspace/paths.ts";

const run = promisify(execFile);
const mac = process.platform === "darwin";
export const assetLimit = 50 * 1024 * 1024;
export function checkSize(size: number) {
	if (size > assetLimit)
		throw new LeafError("asset_too_large", "附件或产物超过 50 MiB");
}
const extensions = new Map([
	["image/heic", ["heic", "heif"]],
	["image/heif", ["heif", "heic"]],
	["image/jpeg", ["jpg", "jpeg"]],
	["image/png", ["png"]],
	["image/gif", ["gif"]],
	["image/webp", ["webp"]],
	["image/svg+xml", ["svg"]],
	["application/pdf", ["pdf"]],
	["image/tiff", ["tiff", "tif"]],
	["image/bmp", ["bmp"]],
	["application/zip", ["zip", "odt", "ods", "odp", "epub"]],
	["application/gzip", ["gz", "tgz"]],
	[
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
		["docx"],
	],
	[
		"application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
		["xlsx"],
	],
	[
		"application/vnd.openxmlformats-officedocument.presentationml.presentation",
		["pptx"],
	],
]);
function validate(name: string, mime: string, bytes: Buffer) {
	const ext = extname(name).slice(1).toLowerCase();
	const match = extensions.get(mime);
	if (
		/executable|sharedlib|mach-binary|msdos-program|dosexec|pie-executable|x-object/.test(
			mime,
		)
	)
		throw new LeafError("type_mismatch", "不能上传可执行文件");
	if (
		match
			? !match.includes(ext)
			: [...extensions.values()].some((list) => list.includes(ext))
	)
		throw new LeafError("type_mismatch", `文件扩展名与内容不符（${mime}）`);
	if (editable(name) && (!isUtf8(bytes) || bytes.includes(0)))
		throw new LeafError("type_mismatch", "源码必须为 UTF-8 文本");
	return ext;
}
function invalid() {
	return new LeafError(
		"conversion_failed",
		"无法解析或转换图片，请检查文件是否完整、尺寸是否过大",
	);
}
async function command(
	dir: string,
	tool: string,
	args: string[],
	input?: Buffer,
	signal?: AbortSignal,
) {
	const direct = process.platform !== "linux";
	const program = tool === "mutool" ? (process.env.LEAF_MUTOOL ?? tool) : tool;
	const job = run(
		direct ? program : "prlimit",
		direct
			? args
			: ["--as=2147483648", `--fsize=${assetLimit + 1}`, "--", tool, ...args],
		{
			cwd: dir,
			signal,
			windowsHide: true,
			timeout: 15000,
			killSignal: "SIGKILL",
			env: {
				PATH: process.env.PATH,
				MAGIC: process.env.LEAF_MAGIC,
				DYLD_LIBRARY_PATH: process.env.DYLD_LIBRARY_PATH,
				SystemRoot: process.env.SystemRoot,
				VIPS_CONCURRENCY: "2",
				LANG: "C.UTF-8",
			},
		},
	);
	try {
		const [{ stdout }] = await Promise.all([
			job,
			input && job.child.stdin ? pipeline([input], job.child.stdin) : undefined,
		]);
		return stdout.trim();
	} catch {
		signal?.throwIfAborted();
		throw invalid();
	}
}
async function dimensions(dir: string, path: string, signal?: AbortSignal) {
	if (mac) {
		const info = await command(
			dir,
			"sips",
			["-g", "pixelWidth", "-g", "pixelHeight", path],
			undefined,
			signal,
		);
		const match = /pixelWidth: (\d+)[\s\S]*pixelHeight: (\d+)/.exec(info);
		if (!match) throw invalid();
		return { width: Number(match[1]), height: Number(match[2]) };
	}
	const header = await command(dir, "vipsheader", [path], undefined, signal);
	const m = /: (\d+)x(\d+) /.exec(header);
	if (!m) throw invalid();
	return { width: Number(m[1]), height: Number(m[2]) };
}
async function converted(dir: string, ext: string, bytes: Buffer) {
	const format = ["heic", "heif", "webp"].includes(ext) ? "png" : ext;
	const output = `output.${format}`;
	if (ext === "svg") {
		if (mac) {
			await writeFile(join(dir, "input.svg"), bytes);
			// SVG pixels are 1/96 inch and PDF points are 1/72 inch.
			await writeFile(
				join(dir, "convert.js"),
				`var page = Document.openDocument("input.svg").loadPage(0);
var box = page.getBounds();
var writer = new DocumentWriter("output.pdf", "pdf", "");
var device = writer.beginPage([0, 0, box[2]*0.75, box[3]*0.75]);
page.run(device, [0.75, 0, 0, 0.75, 0, 0]);
device.close();
writer.endPage();
writer.close();`,
			);
			await command(dir, "mutool", ["run", "convert.js"]);
		} else
			await command(
				dir,
				"rsvg-convert",
				["--format=pdf", "-o", "output.pdf"],
				bytes,
			);
		return "output.pdf";
	}
	const { width, height } = await dimensions(dir, "input");
	const max = Math.max(width, height);
	if (format === ext && max <= 3000) return;
	if (mac)
		await command(dir, "sips", [
			"-s",
			"format",
			format === "jpg" ? "jpeg" : format,
			...(max > 3000 ? ["-Z", "3000"] : []),
			"input",
			"--out",
			output,
		]);
	else
		await command(dir, "vips", [
			"thumbnail",
			"input",
			output,
			"3000",
			"--size",
			"down",
			"--fail-on",
			"error",
		]);
	const size = await dimensions(dir, output);
	if (Math.max(size.width, size.height) !== Math.min(3000, max))
		throw invalid();
	return output;
}
async function result(dir: string, path: string) {
	const full = join(dir, path);
	checkSize((await stat(full)).size);
	return readFile(full);
}
export function renderPdfPage(pdf: Buffer, page: number, scale: number) {
	return withTemporaryFile(pdf, async (dir) => {
		await command(dir, "mutool", [
			"draw",
			"-F",
			"png",
			"-r",
			String(72 * scale),
			"-o",
			"page.png",
			"input",
			String(page),
		]);
		return result(dir, "page.png");
	});
}
async function withInput<T>(
	bytes: Buffer,
	fn: (dir: string) => Promise<T>,
	signal?: AbortSignal,
) {
	checkSize(bytes.length);
	return withTemporaryFile(bytes, fn, signal);
}
async function withTemporaryFile<T>(
	bytes: Buffer,
	fn: (dir: string) => Promise<T>,
	signal?: AbortSignal,
) {
	const dir = await mkdtemp(join(tmpdir(), "leaf-asset-"));
	try {
		await writeFile(join(dir, "input"), bytes, { signal });
		return await fn(dir);
	} finally {
		await rm(dir, { recursive: true, force: true });
	}
}
function temporary<T>(
	name: string,
	bytes: Buffer,
	fn: (dir: string, ext: string, mime: string) => Promise<T>,
	signal?: AbortSignal,
) {
	return withInput(
		bytes,
		async (dir) => {
			const mime = await command(
				dir,
				"file",
				["--brief", "--mime-type", "input"],
				undefined,
				signal,
			);
			return fn(dir, validate(name, mime, bytes), mime);
		},
		signal,
	);
}
/** Inspect input before choosing a decoder. Only final output leaves the temporary directory. */
export function prepare(name: string, bytes: Buffer) {
	return temporary(name, bytes, async (dir, ext) => {
		const figure = [
			"heic",
			"heif",
			"webp",
			"png",
			"jpg",
			"jpeg",
			"svg",
		].includes(ext);
		if (!figure) return { name, bytes, figure };
		const output = await converted(dir, ext, bytes);
		const stem = name.slice(0, -ext.length - 1).replace(/[#$%&{}~^]/g, "-");
		return {
			name: stem + (output ? extname(output) : extname(name)),
			bytes: output ? await result(dir, output) : bytes,
			figure,
		};
	});
}
/** Read the checked file descriptor for both local previews and metadata queries. */
export async function readImage(full: string, signal?: AbortSignal) {
	const file = await open(
		full,
		constants.O_RDONLY | (windows ? 0 : constants.O_NOFOLLOW),
	);
	try {
		checkSize((await file.stat()).size);
		return await file.readFile({ signal });
	} finally {
		await file.close();
	}
}
/** vipsheader reports PDF page one at 72 dpi, so its dimensions are in points. */
export async function imageInfo(
	name: string,
	full: string,
	signal?: AbortSignal,
): Promise<ImageInfo> {
	const bytes = await readImage(full, signal);
	return temporary<ImageInfo>(
		name,
		bytes,
		async (dir, ext, mime) => {
			if (!mime.startsWith("image/") && ext !== "pdf")
				throw new LeafError("type_mismatch", "请选择图片或 PDF");
			const size = await dimensions(dir, "input", signal);
			return {
				...size,
				format: mime.split("/")[1] ?? ext,
				unit: ext === "pdf" ? "pt" : "px",
				bytes: bytes.length,
			};
		},
		signal,
	);
}
export function pdfCount(pdf: Buffer) {
	return withInput(pdf, async (dir) =>
		Number(
			await command(dir, "mutool", [
				"show",
				"input",
				"trailer/Root/Pages/Count",
			]),
		),
	);
}
async function pdfPage(dir: string, size: number, page = 1) {
	await command(dir, "mutool", [
		"draw",
		"-F",
		"png",
		"-w",
		String(size),
		"-h",
		String(size),
		"-o",
		"page.png",
		"input",
		String(page),
	]);
	return result(dir, "page.png");
}

/** Render only the first page, with the same constraints as uploaded PDF previews. */
export function thumbnail(pdf: Buffer) {
	async function render(dir: string) {
		const pages = Number(
			await command(dir, "mutool", [
				"show",
				"input",
				"trailer/Root/Pages/Count",
			]),
		);
		if (!Number.isSafeInteger(pages) || pages < 1) throw invalid();
		return { pages, image: await pdfPage(dir, 720) };
	}
	return process.platform !== "linux"
		? withInput(pdf, render)
		: temporary("main.pdf", pdf, render);
}
export function preview(
	name: string,
	bytes: Buffer,
	signal?: AbortSignal,
	pageNumber = 1,
) {
	if (process.platform !== "linux" && /\.pdf$/i.test(name))
		return withInput(bytes, async (dir) => {
			const page = await pdfPage(dir, 1600, pageNumber);
			return {
				mime: "image/png",
				bytes: page,
				width: page.readUInt32BE(16),
				height: page.readUInt32BE(20),
			};
		});
	return temporary(
		name,
		bytes,
		async (dir, ext, mime) => {
			if (ext === "pdf") {
				const page = await pdfPage(dir, 1600, pageNumber);
				return {
					mime: "image/png",
					bytes: page,
					...(await dimensions(dir, "page.png", signal)),
				};
			}
			if (["heic", "heif", "tiff", "tif"].includes(ext)) {
				await command(
					dir,
					mac ? "sips" : "vips",
					mac
						? ["-s", "format", "png", "input", "--out", "image.png"]
						: ["copy", "input", "image.png"],
					undefined,
					signal,
				);
				return {
					mime: "image/png",
					bytes: await result(dir, "image.png"),
					...(await dimensions(dir, "image.png", signal)),
				};
			}
			if (!["png", "jpg", "jpeg", "gif", "webp"].includes(ext))
				throw new LeafError("type_mismatch", "不支持预览该文件");
			return { mime, bytes, ...(await dimensions(dir, "input", signal)) };
		},
		signal,
	);
}
