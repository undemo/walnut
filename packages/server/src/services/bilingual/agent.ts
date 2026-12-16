import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { digest, link } from "@leaf/bilingual";
import { LeafError, type Patch, type PatchView } from "@leaf/protocol";
import type { SelectionTarget } from "@leaf/workspace-port";
import { expected } from "../../workspace/batch.ts";
import { diskText } from "../../workspace/document.ts";
import type { Workspace } from "../../workspace/workspace.ts";
import { inside, replace, translation } from "./edit.ts";
import { aligned, sourcePart } from "./selection.ts";
import type { BilingualService } from "./service.ts";
import { write } from "./storage.ts";
import { type View, view } from "./view.ts";

type AgentPatch = Extract<Patch, { origin: "agent" }>;
export type Position = NonNullable<PatchView["location"]> & {
	zh?: NonNullable<PatchView["location"]>;
};

export async function pairedEdit(
	ws: Workspace,
	service: BilingualService | undefined,
	span: SelectionTarget,
	after: string,
	zh?: string,
): Promise<Pick<AgentPatch, "anchor" | "before" | "after" | "zh">> {
	const { paired, before } = span;
	const { zh: _zh, ...anchor } = span.anchor;
	const file = await aligned(ws, service, anchor.path);
	const row = file?.rows.find((r) => r.en.id === anchor.blockId);
	if (!file || !row) {
		if (paired) throw new LeafError("anchor_lost", "配对已失效");
		if (zh !== undefined)
			throw new LeafError("invalid_structure", "目标没有配对，请省略 zh。");
		return { anchor, before, after };
	}
	const original = sourcePart(file.v.zh, row.zh.id);
	if (
		!original ||
		!paired ||
		paired.id !== original.id ||
		paired.text !== original.text
	)
		throw new LeafError("anchor_lost", "中文已变化");
	const en = sourcePart(file.v.en, anchor.blockId);
	const loc = await ws.resolve(anchor);
	if (!en || loc.status === "lost")
		throw new LeafError("anchor_lost", "英文已变化");
	const from = loc.range.from - en.range.from;
	const to = loc.range.to - en.range.from;
	if (from < 0 || to > en.text.length || en.text.slice(from, to) !== before)
		throw new LeafError("anchor_lost", "英文选区已变化");
	const text = replace(en.text, { from, to }, after);
	const whole = en.kind === "environment";
	if (original.text.length > 4096 || (whole && en.text.length > 4096))
		throw new LeafError("invalid_structure", "原文超过 4096 码元，请先拆段。");
	const translated = await translation(
		ws.root,
		text,
		zh,
		inside(file.v.en.parts, en.range),
		inside(file.v.zh.parts, original.range),
	);
	return {
		...(whole
			? { anchor: { ...anchor, quote: "" }, before: en.text, after: text }
			: { anchor, before, after }),
		zh: {
			blockId: original.id,
			before: original.text,
			after: translated,
			enHash: digest(en.text),
		},
	};
}

export async function locatePair(
	ws: Workspace,
	service: BilingualService | undefined,
	p: AgentPatch,
) {
	const file = await aligned(ws, service, p.anchor.path);
	if (!file || !p.zh) return;
	const en = sourcePart(file.v.en, p.anchor.blockId);
	const zh = sourcePart(file.v.zh, p.zh.blockId);
	if (!en || !zh || digest(en.text) !== p.zh.enHash || zh.text !== p.zh.before)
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
	const en = file && sourcePart(file.v.en, p.anchor.blockId);
	if (!file || !row || !en || !pos.zh || !p.zh)
		throw new LeafError("version_conflict", "配对已变化");
	const previous = inside(file.v.en.parts, en.range).map((part) => part.id);
	const writes = [
		replacement(ws, file.v.en, pos, p.after),
		replacement(ws, file.v.zh, pos.zh, p.zh.after),
	];
	await ws.apply("agent", { writes, before: null, revision: ws.revision });
	try {
		const next = await view(ws, p.anchor.path);
		const english = inside(next.en.parts, {
			from: en.range.from,
			to: en.range.to + p.after.length - p.before.length,
		});
		const chinese = inside(next.zh.parts, {
			from: pos.zh.range.from,
			to: pos.zh.range.from + p.zh.after.length,
		});
		const rows = link(chinese, english);
		if (!rows || (p.zh.after.trim() && !rows.length)) return false;
		file.paired(next, previous, rows);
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
