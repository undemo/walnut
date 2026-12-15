import { hash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Cancellation, NativeBuild } from "@leaf/native";
import { LeafError, type ProjectId } from "@leaf/protocol";
import writeAtomic from "write-file-atomic";
import { z } from "zod";
import { inventory } from "../workspace/files.ts";
import { windows } from "../workspace/paths.ts";
import { thumbnail } from "./images.ts";
import type { PreviewService } from "./preview.ts";

const cached = z.object({
	stamp: z.string(),
	pages: z.number().int().positive(),
	image: z.string(),
});
function version(root: string) {
	const { files } = inventory(root, new Set());
	const visible = [...files].filter(([path]) => !path.startsWith("."));
	if (windows) visible.sort();
	return hash("sha256", JSON.stringify(visible));
}
function read(path: string, stamp: string) {
	if (!existsSync(path)) return;
	const data = cached.parse(JSON.parse(readFileSync(path, "utf8")));
	if (data.stamp === stamp)
		return { pages: data.pages, image: Buffer.from(data.image, "base64") };
}

/** Serve cache hits immediately. Serialize cold builds without opening live workspaces. */
export class Covers {
	private queue = Promise.resolve();
	private readonly cancel = new Cancellation();
	private readonly path: (id: ProjectId) => string;
	private readonly cache: (id: ProjectId) => string;
	private readonly preview: (path: string) => PreviewService | undefined;
	constructor(
		path: Covers["path"],
		cache: Covers["cache"],
		preview: Covers["preview"],
	) {
		this.path = path;
		this.cache = cache;
		this.preview = preview;
	}
	/** 项目文件版本；封面由它唯一决定，可作 HTTP ETag。 */
	stamp(id: ProjectId) {
		return version(this.path(id));
	}
	async get(id: ProjectId, signal: AbortSignal) {
		const hit = read(this.cache(id), this.stamp(id));
		if (hit) return hit;
		const job = this.queue.then(() => {
			signal.throwIfAborted();
			return this.generate(id);
		});
		this.queue = job.then(
			() => {},
			() => {},
		);
		return job;
	}
	private async generate(id: ProjectId) {
		const path = this.path(id),
			stamp = version(path);
		const hit = read(this.cache(id), stamp);
		if (hit) return hit;
		const preview = this.preview(path);
		const pdf = preview?.current && preview.pdf(preview.current.revision);
		const data = await thumbnail(await (pdf ?? this.compile(path)));
		if (version(this.path(id)) !== stamp)
			throw new LeafError("version_conflict", "封面生成期间项目已更改");
		writeAtomic.sync(
			this.cache(id),
			JSON.stringify({ ...data, stamp, image: data.image.toString("base64") }),
		);
		return data;
	}
	private async compile(path: string) {
		const build = await NativeBuild.run(path, 1, 72, false, this.cancel);
		return build.readPdf();
	}
	close() {
		this.cancel.cancel();
		return this.queue;
	}
}
