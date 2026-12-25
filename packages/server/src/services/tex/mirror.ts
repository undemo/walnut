import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { mkdtemp, rename, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { text } from "node:stream/consumers";
import { pipeline } from "node:stream/promises";
import {
	archivedFandol,
	basePackages,
	Catalog,
	type TexPackage,
} from "./catalog.ts";

const defaults = [
	"mirrors.tuna.tsinghua.edu.cn",
	"mirrors.bfsu.edu.cn",
	"mirrors.nju.edu.cn",
	"mirrors.aliyun.com",
	"mirrors.cloud.tencent.com",
]
	.map((host) => `https://${host}/CTAN/systems/texlive/tlnet`)
	.concat(
		"https://mirror.ctan.org/systems/texlive/tlnet",
		"https://tlnet.yihui.org",
	);

type Archive = Pick<TexPackage, "name" | "size" | "checksum">;
export type Progress = (name: string, bytes: number, total: number) => void;

export class IntegrityError extends Error {}

/** Use the same xz CLI for a streamed archive and for the small text index. */
export async function unpack<T>(
	file: string,
	read: (data: AsyncIterable<Uint8Array>) => Promise<T>,
) {
	const xz = spawn(
		process.env.LEAF_XZ ?? "xz",
		["-dc", "--memlimit=128MiB", "--", file],
		{ windowsHide: true },
	);
	try {
		const [result, [status]] = await Promise.all([
			// tar may stop at its end marker before xz writes the final padding.
			read(xz.stdout.iterator({ destroyOnReturn: false })).then((result) => {
				xz.stdout.resume();
				return result;
			}),
			once(xz, "close"),
		]);
		if (status !== 0) throw new IntegrityError(`无法解压 ${file}`);
		return result;
	} finally {
		xz.kill();
	}
}

export async function readCatalog(file: string) {
	const catalog = new Catalog(await unpack(file, (data) => text(data)));
	for (const name of basePackages) catalog.package(name);
	return catalog;
}

async function download(
	url: string,
	file: string,
	signal?: AbortSignal,
	pkg?: Archive,
	progress?: Progress,
) {
	// Allow a slow transfer after a short connection deadline.
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 6000);
	const limit = AbortSignal.timeout(15000 + Math.ceil((pkg?.size ?? 0) / 128));
	const signals = [controller.signal, limit];
	if (signal) signals.push(signal);
	const response = await fetch(url, {
		signal: AbortSignal.any(signals),
	}).finally(() => clearTimeout(timeout));
	if (!response.ok || !response.body) {
		await response.body?.cancel();
		throw Error(`${url} HTTP ${response.status}`);
	}
	let bytes = 0;
	const digest = createHash("sha512");
	await pipeline(
		response.body,
		async function* (chunks) {
			for await (const chunk of chunks) {
				bytes += chunk.byteLength;
				if (bytes > (pkg?.size ?? 8 * 1024 * 1024))
					throw new IntegrityError("超过预期大小");
				if (pkg) progress?.(pkg.name, bytes, pkg.size);
				digest.update(chunk);
				yield chunk;
			}
		},
		createWriteStream(file),
	);
	if (pkg && (bytes !== pkg.size || digest.digest("hex") !== pkg.checksum))
		throw new IntegrityError(`${pkg.name} 校验失败`);
}

/** Only a verified file can replace a working local copy. */
export class Mirrors {
	private roots: string[];
	constructor(
		roots = process.env.LEAF_TEX_MIRRORS?.trim()
			? process.env.LEAF_TEX_MIRRORS.split(",")
			: defaults,
	) {
		this.roots = roots.map((s) => s.trim().replace(/\/+$/, "")).filter(Boolean);
	}
	index(dest: string, signal?: AbortSignal) {
		return this.fetch("tlpkg/texlive.tlpdb.xz", dest, readCatalog, signal);
	}
	archive(
		pkg: Archive,
		dest: string,
		signal?: AbortSignal,
		progress?: Progress,
	) {
		return this.fetch(
			`archive/${pkg.name}.tar.xz`,
			dest,
			async () => {},
			signal,
			pkg,
			progress,
		);
	}
	private async fetch<T>(
		path: string,
		dest: string,
		verify: (file: string) => Promise<T>,
		signal?: AbortSignal,
		pkg?: Archive,
		progress?: Progress,
	) {
		const tmp = await mkdtemp(join(dirname(dest), ".download-"));
		const file = join(tmp, "content.xz");
		const errors: unknown[] = [];
		try {
			const roots =
				pkg === archivedFandol
					? [
							"https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final",
						]
					: this.roots;
			for (const root of roots) {
				try {
					await download(`${root}/${path}`, file, signal, pkg, progress);
					const result = await verify(file);
					signal?.throwIfAborted();
					await rename(file, dest);
					if (roots === this.roots)
						this.roots = [root, ...this.roots.filter((s) => s !== root)];
					return result;
				} catch (error) {
					signal?.throwIfAborted();
					errors.push(error);
				}
			}
			throw (
				errors.find((e) => e instanceof IntegrityError) ??
				new AggregateError(errors, "TeX 镜像连接失败")
			);
		} finally {
			await rm(tmp, { force: true, recursive: true });
		}
	}
}
