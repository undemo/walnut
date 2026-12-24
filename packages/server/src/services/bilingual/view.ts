import {
	action,
	argumentProblem,
	type Language,
	link,
	type Pair,
	pair,
	pairMismatch,
	protect,
	rebind,
	type Segment,
	segments,
	status,
	translationRoute,
	translations,
} from "@leaf/bilingual";
import {
	type AlignmentEntry,
	type BlockId,
	type FilePath,
	LeafError,
} from "@leaf/protocol";
import type { Workspace } from "../../workspace/workspace.ts";
import type { FileSync } from "./file.ts";
import { shadow, type Table } from "./storage.ts";

export async function read(ws: Workspace, path: FilePath) {
	const { text, version } = ws.open(path);
	const list = await ws.blocks.list(path, version);
	return { path, text, version, parts: segments(list.blocks, text) };
}

export async function view(ws: Workspace, path: FilePath) {
	const [zh, en] = await Promise.all([read(ws, shadow(path)), read(ws, path)]);
	ws.blocks.check(zh.path, zh.version);
	ws.blocks.check(en.path, en.version);
	return { zh, en };
}
export function moved(
	files: Map<FilePath, FileSync>,
	path: FilePath,
	text: string,
) {
	return [...files.values()].some(
		(file) =>
			file.v.en.path !== path &&
			file.rows.some((row) => row.zh.text === text && !file.has(row.zh.id)),
	);
}
/** Recheck old machine translations without touching pinned rows or either edited side. */
function recover(rows: Pair[], snapshot: View) {
	for (const row of rows) {
		if (row.pinned) continue;
		const en = snapshot.en.parts.find((b) => b.id === row.en.id);
		const zh = snapshot.zh.parts.find((b) => b.id === row.zh.id);
		if (!en || !zh) continue;
		if (
			row.untranslated === "en" &&
			row.en.text === row.zh.text &&
			en.text === zh.text &&
			row.en.text === (en.original ?? en.text) &&
			row.zh.text === (zh.original ?? zh.text)
		) {
			if (en.copy || row.en.text !== en.text) {
				Object.assign(row, pair(zh, en));
				if (en.copy) delete row.untranslated;
			}
		} else if (
			!row.untranslated &&
			row.en.text === en.text &&
			row.zh.text === zh.text &&
			!en.copy &&
			!zh.copy
		) {
			const source = protect(en.text),
				target = protect(zh.text);
			if (
				source.parts.length === target.parts.length &&
				source.parts.every((part, i) => part === target.parts[i]) &&
				argumentProblem(source, target.text)
			)
				row.untranslated = "en";
		}
	}
}
export function bind(
	state: Table,
	path: FilePath,
	snapshot: View,
	fresh: boolean,
	sourceSlot = translationRoute(state).sourceSlot,
) {
	const { zh, en } = snapshot;
	const rows = fresh ? link(zh.parts, en.parts, sourceSlot) : state.files[path];
	if (!rows) throw new LeafError("init_conflict", "中英文结构不一致");
	if (!fresh) {
		rebind(rows, zh.parts, en.parts);
		if (state.direction === "en-to-zh") recover(rows, snapshot);
	}
	state.files[path] = rows;
	state.groups[path] ??= [];
	return { rows, groups: state.groups[path] };
}
export type View = Awaited<ReturnType<typeof view>>;
export type Plan = {
	lang: Language;
	source: Segment[];
	target: Segment[];
	row?: Pair;
	structure?: NonNullable<AlignmentEntry["structure"]>;
	edge?: "before" | "after";
	review: boolean;
	deleted?: BlockId[];
};
type Activity = Pick<
	AlignmentEntry,
	"activity" | "proposal" | "error" | "detail"
>;
export type Task = Activity & { plan: Plan };
export function ids(plan: Plan) {
	return [
		...plan.source,
		...(plan.structure === "insert" ? [] : plan.target),
	].map((b) => b.id);
}
export function other(lang: Language) {
	return lang === "zh" ? "en" : "zh";
}
function lookup(parts: Segment[], id: BlockId) {
	const b = parts.find((b) => b.id === id);
	if (!b) throw new LeafError("anchor_lost", "请重新定位段落");
	return b;
}

export function ordinary(
	v: View,
	row: Pair,
	lang: Language,
	review?: boolean,
): Plan {
	const to = other(lang);
	const source = lookup(v[lang].parts, row[lang].id);
	const target = lookup(v[to].parts, row[to].id);
	if (source.copy || target.copy)
		throw new LeafError("invalid_structure", "仅复制的段落不能翻译");
	review ??=
		action(
			row,
			lang === "zh" ? source.text : target.text,
			lang === "zh" ? target.text : source.text,
			lang,
			true,
		) === "review";
	return { lang, source: [source], target: [target], row, review };
}

/** Keep only groups whose exact source, target and adjacency still match. */
export function current(v: View, plan: Plan) {
	function match(parts: Segment[], expected: Segment[]) {
		const start = parts.findIndex((b) => b.id === expected[0]?.id);
		return expected.every(
			(b, i) =>
				b.id === parts[start + i]?.id && b.text === parts[start + i]?.text,
		);
	}
	if (plan.deleted?.some((id) => v[plan.lang].parts.some((b) => b.id === id)))
		return false;
	return (
		match(v[plan.lang].parts, plan.source) &&
		match(v[other(plan.lang)].parts, plan.target)
	);
}

function side(b: Segment) {
	return { id: b.id, range: b.range };
}
function entry(
	tasks: Map<BlockId, Task>,
	conflicts: Set<BlockId>,
	zh?: Segment,
	en?: Segment,
	row?: Pair,
): AlignmentEntry[] {
	const part = zh ?? en;
	if (!part) return [];
	const task = tasks.get(part.id) ?? (en && tasks.get(en.id));
	const state = row
		? status(row, zh?.text, en?.text)
		: zh
			? "pending"
			: "zh-stale";
	const structural =
		conflicts.has(part.id) ||
		(en && conflicts.has(en.id)) ||
		((!en || !zh) && !task?.plan.structure);
	return [
		{
			...(zh ? { zh: side(zh) } : {}),
			...(en ? { en: side(en) } : {}),
			kind: part.kind,
			pinned: row?.pinned ?? false,
			direction: task && translations[task.plan.lang].direction,
			mode: !zh || !en ? "unpaired" : part.copy ? "copy" : "translate",
			status: structural ? "conflict" : state,
			changes:
				state === "conflict" &&
				!structural &&
				en &&
				zh &&
				row &&
				!pairMismatch(en, zh)
					? {
							en: { before: row.en.text, after: en.text },
							zh: { before: row.zh.text, after: zh.text },
						}
					: undefined,
			activity: task?.activity ?? "idle",
			structure: task?.plan.structure,
			error: task?.error,
			detail: task?.detail,
			proposal: task?.proposal,
		},
	];
}
export function entries(
	v: View,
	rows: Pair[],
	tasks: Map<BlockId, Task>,
	conflicts: Set<BlockId>,
) {
	const result: AlignmentEntry[] = [];
	const add = (z?: Segment, e?: Segment, r?: Pair) =>
		result.push(...entry(tasks, conflicts, z, e, r));
	const linked = new Set<BlockId>();
	for (const row of rows) {
		linked.add(row.zh.id);
		linked.add(row.en.id);
		add(
			v.zh.parts.find((b) => b.id === row.zh.id),
			v.en.parts.find((b) => b.id === row.en.id),
			row,
		);
	}
	for (const b of v.zh.parts) if (!linked.has(b.id)) add(b);
	for (const b of v.en.parts) if (!linked.has(b.id)) add(undefined, b);
	return result.sort(
		(a, b) =>
			((a.zh ?? a.en)?.range.from ?? 0) - ((b.zh ?? b.en)?.range.from ?? 0),
	);
}
export function failure(e: unknown): AlignmentEntry["error"] {
	if (e instanceof LeafError)
		switch (e.code) {
			case "model_unavailable":
			case "history_disabled":
			case "history_unavailable":
			case "version_conflict":
			case "invalid_structure":
				return e.code;
		}
	return "bilingual_io";
}
export function candidates(v: View, rows: Pair[]) {
	return rows.flatMap((row) => {
		const zh = v.zh.parts.find((b) => b.id === row.zh.id),
			en = v.en.parts.find((b) => b.id === row.en.id);
		return zh && en ? [{ row, zh, en }] : [];
	});
}
