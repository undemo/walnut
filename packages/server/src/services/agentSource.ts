import {
	type AgentAnchor,
	anchor,
	type BlockId,
	documentPath,
	LeafError,
	type Params,
	selectionLimit,
} from "@leaf/protocol";
import type {
	AttachedFile,
	SelectionTarget,
	SourceBlock,
	Target,
} from "@leaf/workspace-port";
import { texPaths } from "../workspace/blocks.ts";
import type { Workspace } from "../workspace/workspace.ts";
import {
	aligned,
	mapSelection,
	paired,
	verifyChinese,
} from "./bilingual/selection.ts";
import type { BilingualService } from "./bilingual/service.ts";

function limit(count: number, length: number) {
	if (count > selectionLimit.count || length > selectionLimit.length)
		throw new LeafError(
			"selection_too_large",
			"请减少文件或缩小选区，最多 8 项，共 4096 个码元",
		);
}
function lost(): never {
	throw new LeafError("anchor_lost", "原文已变化或选区无法定位，请重新选择");
}

/** Capture intersections on the same version of the native index. */
export async function selection(
	ws: Workspace,
	{ path, version, range }: Params<"agent.selection">,
	service?: BilingualService,
) {
	const zh = path.startsWith(".leaf/zh/");
	if (zh) await service?.registered(path);
	const { from, to } = range;
	ws.blocks.check(path, version);
	if (from === to) throw new LeafError("invalid_params", "请先选择一段源码");
	if (to > ws.open(path).text.length)
		throw new LeafError("invalid_params", "选区超出源码范围");
	const index = await ws.blocks.current();
	const local = anchor
		.extend({ path: documentPath })
		.array()
		.nullable()
		.parse(await index.selection(path, from, to));
	ws.blocks.check(path, version);
	if (!local) throw new LeafError("invalid_params", "选区超出源码范围");
	if (!local.length) lost();
	const anchors: AgentAnchor[] = zh
		? await mapSelection(ws, service, path, local)
		: local;
	limit(
		anchors.length,
		anchors.reduce((n, a) => n + a.quote.length + (a.zh?.quote.length ?? 0), 0),
	);
	return { anchors };
}

export async function attachments(
	ws: Workspace,
	anchors: AgentAnchor[],
	service?: BilingualService,
	files: AttachedFile[] = [],
): Promise<SelectionTarget[]> {
	let size = files.length ? JSON.stringify(files).length : 0;
	limit(anchors.length + files.length, size);
	const items: SelectionTarget[] = [];
	for (const a of anchors) {
		const loc = await ws.resolve(a);
		if (loc.status === "lost") lost();
		const before = ws.open(loc.path).text.slice(loc.range.from, loc.range.to);
		if (a.quote && a.quote !== before) lost();
		const file = await aligned(ws, service, a.path);
		await verifyChinese(ws, file, a);
		size += before.length + (a.zh?.quote.length ?? 0);
		limit(anchors.length + files.length, size);
		const captured = await selection(ws, loc);
		const [item] = captured.anchors;
		if (!item || captured.anchors.length !== 1 || item.quote !== before) lost();
		items.push({
			anchor: a.zh ? { ...item, zh: a.zh } : item,
			before,
			paired: paired(file, item.blockId),
		});
	}
	return items;
}

/** Block queries and proposals share the same indexed document view. */
export async function sourceBlocks(
	ws: Workspace,
	signal?: AbortSignal,
	service?: BilingualService,
) {
	const items: SourceBlock[] = [];
	for (const path of texPaths(ws)) {
		signal?.throwIfAborted();
		const file = await aligned(ws, service, path);
		const { text, version } = ws.open(path);
		const { blocks } = await ws.blocks.list(path, version);
		for (const { id, kind, parent, range } of blocks) {
			const match = paired(file, id);
			items.push({
				...(match ? { paired: match } : {}),
				path,
				id,
				kind,
				parent,
				text: text.slice(range.from, range.to),
			});
		}
	}
	return items;
}

export async function targetSpan(
	ws: Workspace,
	target: Target,
): Promise<SelectionTarget> {
	if ("anchor" in target) return target;
	const { block, quote } = target;
	const { path, id } = block;
	const { version, text } = ws.open(path);
	const { blocks } = await ws.blocks.list(path, version);
	const current = blocks.find((b) => b.id === id);
	if (
		!current ||
		text.slice(current.range.from, current.range.to) !== block.text
	)
		lost();
	const before = quote ?? block.text;
	if (!quote)
		return {
			anchor: { path, blockId: id, quote: "", prefix: "", suffix: "" },
			before,
			paired: block.paired,
		};
	const from = current.range.from + block.text.indexOf(before);
	const { anchors } = await selection(ws, {
		path,
		version,
		range: { from, to: from + before.length },
	});
	const a = anchors.find((a) => a.blockId === id && a.quote === before);
	if (!a) lost();
	return {
		anchor: a,
		before,
		paired: block.paired,
	};
}

export async function locateBlock(ws: Workspace, id: BlockId) {
	for (const path of texPaths(ws)) {
		const version = ws.version(path);
		const { blocks } = await ws.blocks.list(path, version);
		const match = blocks.find((b) => b.id === id);
		if (match) return { path, version, range: match.range };
	}
	return null;
}
