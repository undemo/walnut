import type { NativeLocator } from "@leaf/native";
import {
	filePath,
	LeafError,
	type Params,
	type PreviewPage,
	rect,
	selection,
	sourceLocation,
} from "@leaf/protocol";
import type { Logger } from "pino";
import { z } from "zod";
import type { Workspace } from "../workspace/workspace.ts";
import type { Revision } from "./convergence.ts";
import { blockLines, owner } from "./forward.ts";
import { unavailable } from "./location.ts";
import { pending } from "./pageChanges.ts";
import type { PreviewService } from "./preview.ts";

const selected = selection.omit({ version: true });
const inputHit = z.object({
	page: z.number(),
	rect: rect.extend({ x: z.number(), y: z.number() }),
	hash: z.string().optional(),
});
const target = z.object({ path: filePath, line: z.number().int().positive() });
export class SyncService {
	private ws: Workspace;
	private preview: PreviewService;
	private log: Logger;
	constructor(ws: Workspace, preview: PreviewService, log: Logger) {
		this.ws = ws;
		this.preview = preview;
		this.log = log;
	}
	blocks(p: Params<"doc.blocks">) {
		return this.ws.blocks.list(p.path, p.version);
	}
	async forward(p: Params<"sync.forward">) {
		const { blocks } = await this.blocks(p);
		this.ws.blocks.check(p.path, p.version);
		const { text } = this.ws.read(p.path);
		const lines = blockLines(text, blocks, p.range);
		const res = await this.preview.locations.query(
			{ ...p, source: { path: p.path, lines } },
			undefined,
			false,
			async (map) => {
				const read = async (path: string, rows: number[]) =>
					z.array(inputHit).parse(await map.highlights(path, rows));
				const direct = await read(p.path, lines);
				if (direct.length || !lines.length) return direct;
				const fallback = owner(text, blocks, lines);
				if (!fallback) return [];
				return read(fallback.generated ?? p.path, fallback.lines ?? []);
			},
			(hits) => !lines.length || hits.length > 0,
		);
		this.ws.blocks.check(p.path, p.version);
		const frame = this.preview.current;
		const hits = res.value.flatMap((h) => {
			const page = frame?.pages.find((v) => v.index === h.page);
			if (!page || (h.hash && h.hash !== page.hash)) return [];
			const r = h.rect,
				x = Math.max(0, r.x),
				y = Math.max(0, r.y);
			const width = Math.min(page.width, r.x + r.width) - x;
			const height = Math.min(page.height, r.y + r.height) - y;
			return width > 0 && height > 0
				? [{ page: h.page, hash: page.hash, rect: { x, y, width, height } }]
				: [];
		});
		if (lines.length && !hits.length && !res.ready) throw pending();
		return { revision: res.revision, seq: res.seq, hits };
	}
	private async reverse(
		map: NativeLocator,
		page: number,
		x: number,
		y: number,
	) {
		const src = target.nullable().parse(await map.backward(page, x, y));
		if (!src) return null;
		const version = this.ws.version(src.path);
		const docs = await this.ws.blocks.current();
		const loc = sourceLocation
			.nullable()
			.parse(await docs.line(src.path, src.line));
		this.ws.blocks.check(src.path, version);
		return loc ? { ...loc, version, line: src.line } : null;
	}
	async backward(p: Params<"sync.backward">) {
		const res = await this.preview.locations.query(
			p,
			p,
			false,
			async (map, page) => {
				if (!page || p.x >= page.width || p.y >= page.height)
					throw new LeafError("invalid_params", "点击位置越界");
				return await this.reverse(map, p.page, p.x, p.y);
			},
		);
		return { revision: res.revision, seq: res.seq, target: res.value };
	}
	private async select(
		p: Params<"sync.resolveSelection">,
		map: NativeLocator,
		page: PreviewPage | undefined,
		job: Revision,
	) {
		if (
			!page ||
			p.rect.x + p.rect.width > page.width ||
			p.rect.y + p.rect.height > page.height
		)
			throw new LeafError("invalid_params", "框选范围越界");
		const docs = await this.ws.blocks.current();
		const data = await map
			.select(p.page, page.width, page.height, p.rect, docs, job.cancel)
			.catch(() => {
				throw unavailable();
			});
		const native = z
			.array(selected.extend({ snapshot: z.boolean() }))
			.parse(data);
		const items = native.map(({ snapshot: _, ...s }) => ({
			...s,
			version: this.ws.version(s.path),
		}));
		return {
			items,
			page,
			figure: native.some((s) => s.snapshot),
		};
	}
	async resolveSelection(p: Params<"sync.resolveSelection">) {
		const start = performance.now();
		try {
			const result = await this.preview.locations.query(
				p,
				p,
				true,
				(map, page, job) => this.select(p, map, page, job),
			);
			const { items, page, figure } = result.value;
			const snapshot = figure
				? this.preview.locations.snapshot(page, p.rect)
				: undefined;
			return {
				revision: result.revision,
				seq: result.seq,
				items,
				...(snapshot ? { snapshotUrl: snapshot } : {}),
			};
		} finally {
			this.log.info(
				{
					revision: p.revision,
					page: p.page,
					resolveMs: performance.now() - start,
				},
				"sync.resolveSelection",
			);
		}
	}
}
