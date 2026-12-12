import type { NativeImage, NativePacket } from "@leaf/native";
import {
	type PreviewFrame,
	type PreviewPage,
	previewPage,
	rawFrame,
} from "@leaf/protocol";
import { z } from "zod";

export const delivery = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("page"),
		revision: z.number(),
		page: previewPage,
	}),
	z.object({
		kind: z.literal("frame"),
		frame: rawFrame,
		rasterMs: z.number().optional(),
	}),
	z.object({
		kind: z.literal("fault"),
		revision: z.number(),
		message: z.string(),
	}),
	z.object({ kind: z.literal("cancelled"), revision: z.number() }),
]);
export function failurePacket(revision: number, traceId: string): NativePacket {
	const diagnostics = [
		{
			path: "main.tex",
			line: 1,
			severity: "error",
			message: "预览编译失败",
			raw: traceId,
		},
	];
	return {
		data: {
			kind: "frame",
			frame: { revision, pages: [], diagnostics },
		},
		images: [],
	};
}
export function discard(packet: NativePacket) {
	for (const image of packet.images) image.release();
}

class Asset {
	private readers = 0;
	private retired = false;
	private readonly image: NativeImage;
	private readonly density: number;
	constructor(image: NativeImage, density: number) {
		this.density = density;
		this.image = image;
	}
	async render(scale: number) {
		this.readers++;
		try {
			return await this.image.render(Math.min(scale, this.density));
		} finally {
			if (--this.readers === 0 && this.retired) this.image.release();
		}
	}
	release() {
		this.retired = true;
		if (!this.readers) this.image.release();
	}
}

/** Own images for the displayed page table, including inherited suffixes and in-flight readers. */
export class Frames {
	current: PreviewFrame | null = null;
	sealed = false;
	private revision = 0;
	private seq = 0;
	private pages = new Map<number, PreviewPage>();
	private assets = new Map<string, Asset>();
	private published = new Set<number>();
	private prepared:
		| { hash: string; scale: number; png: Promise<Buffer> }
		| undefined;
	begin(revision: number) {
		this.prepared = undefined;
		this.revision = revision;
		this.seq = 0;
		this.sealed = false;
		this.published.clear();
	}
	private acceptsRevision(
		revision: number,
		stage: PreviewFrame["stage"],
		fallback: boolean,
	) {
		if (revision !== this.revision) return false;
		const settled =
			this.current?.revision === revision && this.current.stage === "converged";
		return !settled || (fallback && stage === "converged");
	}
	accept(
		packet: NativePacket,
		stage: PreviewFrame["stage"],
		timings: PreviewFrame["timings"],
		fallback = false,
		density = 1,
		visible = 0,
	) {
		const data = delivery.parse(packet.data);
		const revision =
			data.kind === "frame" ? data.frame.revision : data.revision;
		if (
			!this.acceptsRevision(revision, stage, fallback) ||
			data.kind === "fault" ||
			data.kind === "cancelled" ||
			(data.kind === "page" && this.sealed)
		) {
			discard(packet);
			return null;
		}
		let diagnostics: PreviewFrame["diagnostics"] = [];
		if (data.kind === "page") {
			this.progress(data.page, packet, density, visible);
		} else {
			diagnostics = this.finish(data.frame, packet, density);
			if (data.rasterMs !== undefined) timings.rasterMs = data.rasterMs;
		}
		this.prune();
		this.current = {
			revision,
			seq: this.seq++,
			syncState: this.sealed ? "unavailable" : "pending",
			stage,
			timings,
			diagnostics,
			pages: [...this.pages.values()].sort((a, b) => a.index - b.index),
		};
		return this.current;
	}
	private progress(
		page: PreviewPage,
		packet: NativePacket,
		density: number,
		visible: number,
	) {
		this.install([page], packet, density);
		if (
			page.index === visible &&
			this.current?.stage === "converged" &&
			this.current.pages.find((p) => p.index === visible)?.hash !== page.hash
		)
			this.prepare(page.hash, density);
		this.published.add(page.index);
	}
	state(syncState: PreviewFrame["syncState"]) {
		const frame = this.current;
		if (!frame || frame.revision !== this.revision || this.sealed) return null;
		this.current = { ...frame, seq: this.seq++, syncState };
		return this.current;
	}
	private finish(
		frame: z.infer<typeof rawFrame>,
		packet: NativePacket,
		density: number,
	) {
		const errors = frame.diagnostics.some((d) => d.severity === "error");
		if (this.sealed || errors) {
			this.sealed = true;
			discard(packet);
			return errors
				? frame.diagnostics
				: (this.current?.diagnostics ?? frame.diagnostics);
		}
		this.install(frame.pages, packet, density);
		const keep = new Set(frame.pages.map((p) => p.index));
		for (const i of this.pages.keys())
			if (!keep.has(i) && !this.published.has(i)) this.pages.delete(i);
		return frame.diagnostics;
	}
	private install(pages: PreviewPage[], packet: NativePacket, density: number) {
		for (const [i, page] of pages.entries()) {
			const image = packet.images[i];
			if (!image) throw new Error("缺少已发布页面的图像");
			if (this.assets.has(page.hash)) image.release();
			else this.assets.set(page.hash, new Asset(image, density));
			this.pages.set(page.index, page);
		}
	}
	private prune() {
		const used = new Set([...this.pages.values()].map((p) => p.hash));
		for (const [hash, asset] of this.assets)
			if (!used.has(hash)) {
				asset.release();
				this.assets.delete(hash);
			}
	}
	private prepare(hash: string, scale: number) {
		const asset = this.assets.get(hash);
		if (!asset) return;
		const png = asset.render(scale);
		this.prepared = { hash, scale, png };
		void png.catch(() => {
			if (this.prepared?.png === png) this.prepared = undefined;
		});
	}
	render(hash: string, scale: number) {
		const asset = this.assets.get(hash);
		if (!asset) throw new Error("页面已失效");
		const prepared = this.prepared;
		if (prepared?.hash === hash && prepared.scale === scale) {
			this.prepared = undefined;
			return prepared.png;
		}
		return asset.render(scale);
	}
	close() {
		this.prepared = undefined;
		this.pages.clear();
		this.prune();
	}
}
