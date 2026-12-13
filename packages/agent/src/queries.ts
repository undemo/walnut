import type { BlockId, FilePath } from "@leaf/protocol";
import type { SourceBlock, WorkspacePort } from "@leaf/workspace-port";

export class ToolHint extends Error {}

/** Truncate UTF-16 without splitting a surrogate pair. */
function clip(text: string, n: number) {
	return text.slice(0, n).replace(/[\uD800-\uDBFF]$/, "");
}

export function page<T>(
	items: Iterable<T>,
	offset: number,
	count: number,
	max: number,
	params: object = {},
	meta: object = {},
) {
	const result: T[] = [];
	let index = 0;
	for (const item of items) {
		if (index++ < offset) continue;
		const next = { ...params, offset: offset + result.length };
		if (
			result.length === count ||
			JSON.stringify({
				...meta,
				items: [...result, item],
				next: { ...next, offset: next.offset + 1 },
			}).length > max
		) {
			if (!result.length)
				throw new ToolHint("结果过长，请缩短查询或在本地查看。");
			return { ...meta, items: result, next };
		}
		result.push(item);
	}
	return { ...meta, items: result };
}

type Include = (id: BlockId) => boolean;
export function outline(
	blocks: SourceBlock[],
	parent: BlockId | undefined,
	offset: number,
	include?: Include,
	zh?: boolean,
) {
	if (parent && !blocks.some((b) => b.id === parent && b.kind === "heading"))
		throw new ToolHint("父标题不存在，请先调用 outline 获取标题 ID。");
	const counts = new Map<BlockId, number>();
	for (const { parent } of blocks)
		if (parent) counts.set(parent, (counts.get(parent) ?? 0) + 1);
	function* children() {
		for (const { id, kind, path, text, paired, parent: owner } of blocks) {
			if (parent !== owner) continue;
			const title = clip(text.trimStart(), 24).split(/[。！？\n]/, 1)[0];
			yield {
				path,
				id,
				kind,
				title,
				zh:
					paired && include?.(id)
						? clip(paired.text.trimStart(), 24)
						: undefined,
				n: kind === "heading" ? (counts.get(id) ?? 0) : undefined,
			};
		}
	}
	return page(children(), offset, 40, 3600, { parent, zh });
}

export function search(blocks: SourceBlock[], query: string, offset: number) {
	function* matches() {
		for (const { id, text } of blocks) {
			const index = text.indexOf(query);
			if (index < 0) continue;
			const from = Math.max(0, index - 12);
			yield {
				id,
				snippet: clip(text.slice(from).replace(/^[\uDC00-\uDFFF]/, ""), 120),
			};
		}
	}
	return page(matches(), offset, 10, 1800, { query });
}

export function diagnostics(
	frame: ReturnType<WorkspacePort["current"]>,
	offset: number,
) {
	if (!frame) return { pending: true };
	const { revision, stage, diagnostics } = frame;
	const items = diagnostics.map(({ severity, path, line, message }) => ({
		severity,
		path: clip(path, 200),
		line,
		message: clip(message, 160),
		...(message.length > 160 || path.length > 200
			? { more: "请在预览查看完整诊断" }
			: {}),
	}));
	return page(items, offset, 8, 1800, {}, { revision, stage });
}

type Chunk = {
	lang?: "zh";
	paired?: boolean;
	id: BlockId;
	start: number;
	text: string;
};

function expand(blocks: SourceBlock[], ids: BlockId[]) {
	const byId = new Map(blocks.map((b) => [b.id, b]));
	const targets = new Set<SourceBlock>();
	for (const id of ids) {
		const root = byId.get(id);
		if (!root)
			throw new ToolHint("块不存在，请用 outline 或 search 更新块 ID。");
		targets.add(root);
		if (root.kind !== "heading") continue;
		const owners = new Set([id]);
		for (const b of blocks) {
			if (!b.parent || !owners.has(b.parent)) continue;
			targets.add(b);
			owners.add(b.id);
		}
	}
	return [...targets];
}
type Cursor = {
	zh?: boolean | undefined;
	ids: BlockId[];
	offset: number;
	start: number;
};
function fit<T>(
	source: string,
	start: number,
	make: (text: string, end: number) => T,
	payload: (v: T) => unknown = (v) => v,
) {
	if (
		start >= source.length ||
		/^[\uDC00-\uDFFF]/.test(source.slice(start, start + 1))
	)
		throw new ToolHint("start 偏移无效，请从 0 开始或使用上次返回的 next。");
	let size = Math.min(2400, source.length - start);
	while (size > 0) {
		const text = clip(source.slice(start, start + size), size);
		const part = make(text, start + text.length);
		const excess = JSON.stringify(payload(part)).length - 2400;
		if (excess <= 0 && text) return part;
		size -= Math.min(Math.ceil(size / 2), Math.max(excess, 1));
	}
}

export function fileChunk(path: FilePath, source: string, start: number) {
	if (!source && !start) return { start, text: "" };
	const part = fit(source, start, (text, end) => ({
		start,
		text,
		next: end < source.length ? { path, start: end } : undefined,
	}));
	if (!part) throw new ToolHint("文件路径过长，请在本地查看。");
	return part;
}

function chunk(
	items: Chunk[],
	{ id, text: source, paired, chinese }: SourceBlock & { chinese?: boolean },
	cursor: Cursor,
	more: boolean,
) {
	const { start, offset, ids } = cursor;
	return fit(
		source,
		start,
		(text, end) => {
			const next =
				end < source.length
					? { ids, offset, start: end, zh: cursor.zh }
					: more
						? { ids, offset: offset + 1, start: 0, zh: cursor.zh }
						: undefined;
			const item: Chunk = { id, start, text };
			if (chinese) item.lang = "zh";
			else if (paired) item.paired = true;
			return { item, next };
		},
		({ item, next }) => ({ items: [...items, item], next }),
	);
}

/** An edit may only cite text returned to this turn, including paged reads. */
export class ReadSet {
	private shown = new Map<BlockId, { block: SourceBlock; end: number }>();
	read(
		blocks: SourceBlock[],
		ids: BlockId[],
		start: number,
		offset = 0,
		include?: Include,
		zh?: boolean,
	) {
		const items: Chunk[] = [];
		const targets = Array.from(expand(blocks, ids)).flatMap<
			SourceBlock & { chinese?: boolean }
		>((b) =>
			b.paired && include?.(b.id)
				? [b, { ...b, text: b.paired.text, chinese: true }]
				: [b],
		);
		if (offset >= targets.length)
			throw new ToolHint("offset 无效，请从 0 开始或使用上次返回的 next。");
		for (const block of targets.slice(offset)) {
			const { id } = block;
			const cursor = { ids, offset, start, zh };
			const part = chunk(items, block, cursor, ++offset < targets.length);
			if (!part) return { items, next: cursor };
			const { item, next } = part;
			items.push(item);
			const prior = this.shown.get(id);
			if (
				!block.chinese &&
				(!start || (prior?.block.text === block.text && prior.end >= start))
			) {
				this.shown.set(id, { block, end: start + item.text.length });
			}
			if (next?.start) return { items, next };
			start = 0;
		}
		return { items };
	}
	target(id: BlockId, quote: string | undefined) {
		const read = this.shown.get(id);
		if (!read) throw new ToolHint("本轮未读该块，请先 read_blocks 读取该块。");
		const { block, end } = read;
		if (!quote) {
			if (end !== block.text.length)
				throw new ToolHint(
					"整块未读完，请用 next 继续 read_blocks，或用 quote 修改已读片段。",
				);
			return { block };
		}
		const first = block.text.indexOf(quote);
		if (first < 0)
			throw new ToolHint("块中找不到 quote，请按 read_blocks 返回的原文引用。");
		if (first + quote.length > end)
			throw new ToolHint("quote 超出已读范围，请用 next 继续 read_blocks。");
		let count = 1;
		for (
			let pos = block.text.indexOf(quote, first + 1);
			pos !== -1;
			pos = block.text.indexOf(quote, pos + 1)
		)
			count++;
		if (count > 1)
			throw new ToolHint(`quote 在块内出现 ${count} 次，请加长至唯一。`);
		return { block, quote };
	}
}
