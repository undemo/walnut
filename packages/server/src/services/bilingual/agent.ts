import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { digest, link, protect, type Segment, segments } from "@leaf/bilingual";
import { NativeBlocks } from "@leaf/native";
import {
	block,
	LeafError,
	type Patch,
	type PatchView,
	type TextRange,
} from "@leaf/protocol";
import type { SelectionTarget } from "@leaf/workspace-port";
import { expected } from "../../workspace/batch.ts";
import { diskText } from "../../workspace/document.ts";
import type { Workspace } from "../../workspace/workspace.ts";
import { aligned } from "./selection.ts";
import type { BilingualService } from "./service.ts";
import { write } from "./storage.ts";
import { type View, view } from "./view.ts";

type AgentPatch = Extract<Patch, { origin: "agent" }>;
export type Position = NonNullable<PatchView["location"]> & {
	zh?: NonNullable<PatchView["location"]>;
};
function invalid(message: string): never {
	throw new LeafError("invalid_structure", message);
}
function replace(text: string, { from, to }: TextRange, insert: string) {
	return text.slice(0, from) + insert + text.slice(to);
}
function inside(parts: Segment[], from: number, size: number) {
	return parts.filter((b) => b.range.from >= from && b.range.to <= from + size);
}

async function validate(ws: Workspace, en: string, zh: string) {
	for (const text of [en, zh]) {
		if (text.length > 4096) invalid("每种文字限 4096 码元，请缩短改写。");
		if (!protect(text).complete || /⟦\d+⟧/u.test(text))
			invalid("请补全 LaTeX 结构并保留真实命令，不使用占位符。");
	}
	const index = await NativeBlocks.open(ws.root, []);
	const sources = [
		{ path: "en.tex", text: en },
		{ path: "zh.tex", text: zh },
	];
	await index.update(sources, []);
	const [english, chinese] = await Promise.all(
		sources.map(async ({ path, text }) =>
			segments(block.array().parse(await index.blocks(path)), text),
		),
	);
	if (!english || !chinese || english.length !== chinese.length)
		invalid("中英文段数不同，请保留相同的段数，用空行分段。");
	if (!link(chinese, english))
		invalid("中英文块类型不同，标题、公式或仅复制块须保持一致。");
	for (const [i, b] of english.entries()) {
		const a = protect(b.text).parts,
			c = protect(chinese[i]?.text ?? "").parts;
		if (JSON.stringify(a) !== JSON.stringify(c))
			invalid(`第 ${i + 1} 段公式、引用或命令不同，请按原顺序保留相同结构。`);
	}
}

export async function pairedEdit(
	ws: Workspace,
	service: BilingualService | undefined,
	span: SelectionTarget,
	after: string,
	zh?: string,
): Promise<AgentPatch["zh"]> {
	const { anchor, paired } = span;
	const file = await aligned(ws, service, anchor.path);
	const row = file?.rows.find((r) => r.en.id === anchor.blockId);
	const original = file?.v.zh.parts.find((b) => b.id === row?.zh.id);
	if (!file || !original) {
		if (paired) throw new LeafError("anchor_lost", "配对已失效");
		if (zh !== undefined) invalid("目标没有配对，请省略 zh。");
		return;
	}
	if (!paired || paired.id !== original.id || paired.text !== original.text)
		throw new LeafError("anchor_lost", "中文已变化");
	if (zh === undefined)
		invalid("配对块需完整中文 zh，用 read_blocks 传 zh:true 读取。");
	const en = file.v.en.parts.find((b) => b.id === anchor.blockId);
	const loc = await ws.resolve(anchor);
	if (!en || loc.status === "lost")
		throw new LeafError("anchor_lost", "英文已变化");
	const text = replace(
		en.text,
		{ from: loc.range.from - en.range.from, to: loc.range.to - en.range.from },
		after,
	);
	if (original.text.length > 4096)
		invalid("中文原文超过 4096 码元，请先拆段。");
	await validate(ws, text, zh);
	return {
		blockId: original.id,
		before: original.text,
		after: zh,
		enHash: digest(en.text),
	};
}

export async function locatePair(
	ws: Workspace,
	service: BilingualService | undefined,
	p: AgentPatch,
) {
	const file = await aligned(ws, service, p.anchor.path);
	const en = file?.v.en.parts.find((b) => b.id === p.anchor.blockId);
	const zh = file?.v.zh.parts.find((b) => b.id === p.zh?.blockId);
	if (
		!en ||
		!zh ||
		!file ||
		!p.zh ||
		digest(en.text) !== p.zh.enHash ||
		zh.text !== p.zh.before
	)
		return;
	if (!file.rows.some((r) => r.en.id === en.id && r.zh.id === zh.id)) return;
	return { version: file.v.zh.version, range: zh.range };
}

function replacement(
	ws: Workspace,
	side: View["en"],
	pos: Position,
	after: string,
) {
	const { path, text } = side;
	ws.save(path);
	ws.blocks.check(path, pos.version);
	const stamp = expected(ws.root, path);
	const full = join(ws.root, path);
	const next = replace(text, pos.range, after);
	const disk = diskText(readFileSync(full, "utf8"));
	if (disk.text !== text)
		throw new LeafError("version_conflict", "磁盘原文已变化");
	return {
		...write(path, next.replaceAll("\n", disk.newline), stamp),
		executable:
			process.platform !== "win32" && !!(lstatSync(full).mode & 0o111),
	};
}

export async function writePair(
	ws: Workspace,
	service: BilingualService | undefined,
	p: AgentPatch,
	pos: Position,
) {
	const file = await aligned(ws, service, p.anchor.path);
	const row = file?.rows.find(
		(r) => r.en.id === p.anchor.blockId && r.zh.id === p.zh?.blockId,
	);
	const en = file?.v.en.parts.find((b) => b.id === row?.en.id);
	if (!file || !row || !en || !pos.zh || !p.zh)
		throw new LeafError("version_conflict", "配对已变化");
	const writes = [
		replacement(ws, file.v.en, pos, p.after),
		replacement(ws, file.v.zh, pos.zh, p.zh.after),
	];
	await ws.apply("agent", { writes, before: null, revision: ws.revision });
	try {
		const next = await view(ws, p.anchor.path);
		const english = inside(
			next.en.parts,
			en.range.from,
			en.text.length + p.after.length - p.before.length,
		);
		const chinese = inside(next.zh.parts, pos.zh.range.from, p.zh.after.length);
		const rows = link(chinese, english);
		if (!rows || (p.zh.after.trim() && !rows.length))
			invalid("写入后配对不完整");
		for (const r of rows) r.pinned = row.pinned;
		file.paired(next, row, rows);
		return true;
	} catch {
		return false;
	}
}
export function shown(patch: Patch, loc?: Position): PatchView {
	if (!loc) return { patch };
	const { zh, ...location } = loc;
	return zh ? { patch, location, zhLocation: zh } : { patch, location };
}
