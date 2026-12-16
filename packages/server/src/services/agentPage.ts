import { Text } from "@codemirror/state";
import { LeafError } from "@leaf/protocol";
import { z } from "zod";
import { texPaths } from "../workspace/blocks.ts";
import type { Workspace } from "../workspace/workspace.ts";
import { aligned } from "./bilingual/selection.ts";
import type { BilingualService } from "./bilingual/service.ts";
import type { PreviewService } from "./preview.ts";

const lines = z.record(z.string(), z.array(z.number()));

/** Match the displayed sheet to semantic blocks, including floats spanning several lines. */
async function pageBlocks(
	ws: Workspace,
	rows: Record<string, number[]>,
	translated: boolean,
	bilingual: BilingualService | undefined,
) {
	const items = [];
	for (const path of texPaths(ws)) {
		const hits = rows[path];
		if (!hits?.length) continue;
		const pair = translated ? await aligned(ws, bilingual, path) : undefined;
		const source = pair?.v.zh.path ?? path;
		const { version, text } = ws.open(source);
		const { blocks } = await ws.blocks.list(source, version);
		ws.blocks.check(source, version);
		const doc = Text.of(text.split("\n"));
		const ids = new Map(pair?.entries().map((e) => [e.zh?.id, e.en?.id]));
		for (const b of blocks) {
			const line = doc.lineAt(b.range.from).number;
			const end = doc.lineAt(Math.max(b.range.from, b.range.to - 1)).number;
			if (!hits.some((n) => n >= line && n <= end)) continue;
			const id = pair ? ids.get(b.id) : b.id;
			items.push({
				...(id ? { id } : {}),
				path,
				kind: b.kind,
				line,
				text: text.slice(b.range.from, b.range.to),
			});
		}
	}
	// Give floats the most room while keeping an index of the rest of the page.
	return items.map((b) => {
		const limit = b.kind === "environment" ? 2000 : 440;
		return b.text.length <= limit
			? b
			: { ...b, text: `${b.text.slice(0, limit).toWellFormed()}…` };
	});
}

export async function pdfPage(
	ws: Workspace,
	preview: PreviewService,
	translated: boolean,
	bilingual: BilingualService | undefined,
	page: number,
	image: boolean,
	signal?: AbortSignal,
) {
	const frame = preview.current;
	const sheet = frame?.pages.find((p) => p.index === page);
	if (!frame || !sheet)
		throw new LeafError(
			"invalid_params",
			frame?.pages.length ? "页号超出当前 PDF 范围" : "当前没有可用的 PDF 页面",
		);
	const point = {
		revision: frame.revision,
		seq: frame.seq,
		page,
		hash: sheet.hash,
	};
	const blocks = preview.locations
		.query(point, point, false, async (map) =>
			pageBlocks(
				ws,
				lines.parse(await map.pageLines(page)),
				translated,
				bilingual,
			),
		)
		.then(({ value }) => ({ items: value }))
		.catch((error) => {
			if (
				error instanceof LeafError &&
				["sync_pending", "sync_unavailable"].includes(error.code)
			)
				return { items: [], notice: error.message };
			throw error;
		});
	const [result, png] = await Promise.all([
		blocks,
		image
			? preview.render(
					sheet.hash,
					Math.min(2, 2000 / Math.max(sheet.width, sheet.height)),
					signal,
				)
			: undefined,
	]);
	return { ...result, ...(png ? { data: png.toString("base64") } : {}) };
}
