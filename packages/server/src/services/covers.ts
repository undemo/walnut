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
import type { TexService } from "./tex/service.ts";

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
function read(path: string) {
	if (!existsSync(path)) return;
	return cached.parse(JSON.parse(readFileSync(path, "utf8")));
}

/** Serve cache hits immediately. Serialize cold builds without opening live workspaces. */
export class Covers {
	private readonly tex: TexService;
	private queue = Promise.resolve();
	private readonly cancel = new Cancellation();
	private readonly path: (id: ProjectId) => string;
	private readonly cache: (id: ProjectId) => string;
	private readonly preview: (path: string) => PreviewService | undefined;
	constructor(
		path: Covers["path"],
		cache: Covers["cache"],
		preview: Covers["preview"],
		tex: TexService,
	) {
		this.tex = tex;
		this.path = path;
		this.cache = cache;
		this.preview = preview;
	}
	private stamp(id: ProjectId) {
		const path = this.path(id);
		return hash("sha256", version(path) + JSON.stringify(this.tex.fonts(path)));
	}
	async get(id: ProjectId, signal: AbortSignal) {
		const hit = read(this.cache(id));
		if (hit?.stamp === this.stamp(id)) return hit;
		// A refresh outlives the request that received the previous cover.
		const job = this.queue.then(() => {
			if (!hit) signal.throwIfAborted();
			return this.generate(id);
		});
		this.queue = job.then(
			() => {},
			(err) => {
				if (hit) this.tex.log.warn({ err, id }, "cover.refresh");
			},
		);
		return hit ?? job;
	}
	private async generate(id: ProjectId) {
		const path = this.path(id),
			stamp = this.stamp(id);
		const hit = read(this.cache(id));
		if (hit?.stamp === stamp) return hit;
		const preview = this.preview(path);
		const pdf = preview?.current && preview.pdf(preview.current.revision);
		const { pages, image } = await thumbnail(await (pdf ?? this.compile(path)));
		if (this.stamp(id) !== stamp)
			throw new LeafError("version_conflict", "封面生成期间项目已更改");
		const data = { stamp, pages, image: image.toString("base64") };
		writeAtomic.sync(this.cache(id), JSON.stringify(data));
		return data;
	}
	private async compile(path: string) {
		const build = await NativeBuild.run(
			path,
			1,
			72,
			false,
			this.cancel,
			this.tex.fonts(path),
		);
		const inputs = build.inputs;
		if (inputs) this.tex.record(path, inputs);
		return build.readPdf();
	}
	close() {
		this.cancel.cancel();
		return this.queue;
	}
}
