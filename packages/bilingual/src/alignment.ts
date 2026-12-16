import type { Block, BlockId, TextRange } from "@leaf/protocol";
import type { SourceBlock } from "@leaf/workspace-port";
import { protect, restore } from "./protect.ts";
import { type Language, type Pair, pair, status } from "./state.ts";

export type Segment = SourceBlock & {
	range: TextRange;
	copy: boolean;
	original?: string;
};

/** A parser recovery can end a label at an underscore, or include the
 * closing brace of an outer command after a paragraph break. Keep those
 * delimiters in the file and only replace the prose inside the block. */
function prose(raw: string, range: TextRange) {
	let { from, to } = range;
	const line = raw.slice(raw.lastIndexOf("\n", from - 1) + 1, from);
	if (/\\label\s*\{[^{}]*$/.test(line)) {
		const rest = raw.slice(from, to).match(/^[^{}\n]*\}\s*/)?.[0];
		if (rest) from += rest.length;
	}
	const text = raw.slice(from, to);
	const outer = text.match(/\n[ \t]*\}$/);
	if (
		outer &&
		!protect(text).complete &&
		protect(text.slice(0, outer.index)).complete
	)
		to -= outer[0].length;
	return { from, to };
}

/** Use the existing block snapshot. Environment wrappers never own nested prose. */
export function segments(blocks: Block[], raw: string): Segment[] {
	const body = raw.indexOf("\\begin{document}");
	const bibliography = raw.indexOf("\\begin{thebibliography}");
	return blocks.map(({ id, path, range: whole, kind }) => {
		const range = kind === "paragraph" ? prose(raw, whole) : whole;
		const { from, to } = range;
		let text = raw.slice(from, to);
		const copy =
			kind === "equation" ||
			kind === "environment" ||
			from < body ||
			(bibliography !== -1 && from >= bibliography) ||
			!/\p{L}/u.test(protect(text).text);
		if (copy && range !== whole)
			return {
				id,
				path,
				range: whole,
				kind,
				text: raw.slice(whole.from, whole.to),
				copy,
			};
		if (kind === "environment") {
			const nested = blocks.filter(
				(b) =>
					b.range.from > from && b.range.to < to && b.kind !== "environment",
			);
			for (const b of nested.reverse())
				text =
					text.slice(0, b.range.from - from) + text.slice(b.range.to - from);
		}
		return {
			id,
			path,
			range,
			kind,
			text,
			copy,
			...(range.from !== whole.from || range.to !== whole.to
				? { original: raw.slice(whole.from, whole.to) }
				: {}),
		};
	});
}

/** Create editable ASCII targets without putting Chinese prose in the compilation input. */
export function skeleton(raw: string, source: Segment[]) {
	let out = "",
		pos = 0;
	for (const part of source) {
		if (part.copy) continue;
		const p = protect(part.text);
		const placeholder = p.text.replace(/⟦\d+⟧|[^⟦]+/gu, (s) =>
			s.startsWith("⟦") ? s : s.replace(/\S(?:[\s\S]*\S)?/u, "Pending"),
		);
		const value = restore(p, placeholder);
		if (!p.complete || !value || /\p{Script=Han}/u.test(value)) return;
		out += raw.slice(pos, part.range.from) + value;
		pos = part.range.to;
	}
	out += raw.slice(pos);
	if (!/\p{Script=Han}/u.test(out)) return out;
}

/** A copied segment contains only the shell after nested blocks are removed. */
export function pairMismatch(en: Segment, zh: Segment) {
	if (en.kind !== zh.kind) return "kind";
	if (en.copy !== zh.copy || (en.copy && en.text !== zh.text)) return "copy";
}

/** Pair fresh skeletons and complete replacements in source order. */
export function link(zh: Segment[], en: Segment[], initial?: Language) {
	if (zh.length !== en.length) return;
	const rows: Pair[] = [];
	for (const [i, z] of zh.entries()) {
		const e = en[i];
		if (!e || pairMismatch(e, z)) return;
		const row = pair(z, e);
		if (initial && !z.copy) row.untranslated = initial;
		rows.push(row);
	}
	return rows;
}

/** Cold reconcile can retire an ambiguous normalized ID. Rebind only an exact, unique orphan with a surviving peer. */
export function rebind(rows: Pair[], zh: Segment[], en: Segment[]) {
	for (const lang of ["zh", "en"] as const) {
		const peer = lang === "zh" ? "en" : "zh";
		const parts = lang === "zh" ? zh : en;
		const others = lang === "zh" ? en : zh;
		const known = new Set(rows.map((row) => row[lang].id));
		const orphans = parts.filter((b) => !known.has(b.id));
		if (!orphans.length) continue;
		const missing = rows.filter(
			(row) => !parts.some((b) => b.id === row[lang].id),
		);
		for (const row of missing) {
			const counterpart = others.find((b) => b.id === row[peer].id);
			if (
				!counterpart ||
				missing.some((r) => r !== row && r[lang].text === row[lang].text)
			)
				continue;
			const matches = orphans.filter(
				(b) => b.kind === counterpart.kind && b.text === row[lang].text,
			);
			const [match] = matches;
			if (match && matches.length === 1) row[lang].id = match.id;
		}
	}
}

type Plan = {
	kind: "insert" | "delete" | "split" | "merge";
	source: BlockId[];
	target: BlockId[];
	decision: "auto" | "review";
	edge?: "before" | "after";
};
type Change = { before: TextRange; after: TextRange };
function touches(block: Segment, range: TextRange) {
	return block.range.from < range.to && block.range.to > range.from;
}

function affected(blocks: Segment[], range: TextRange, includeEdges: boolean) {
	return blocks.filter(
		(b) =>
			touches(b, range) ||
			(includeEdges &&
				(b.range.to === range.from || b.range.from === range.to)),
	);
}

export function insert(
	source: Segment[],
	target: Segment[],
	added: Segment[],
	rows: Pair[],
	lang: Language,
): Plan | undefined {
	const first = added[0];
	if (!first) return;
	const i = source.indexOf(first);
	const sides = [source[i - 1], source[i + added.length]];
	const other = lang === "zh" ? "en" : "zh";
	const neighbors: BlockId[] = [];
	let review = false;
	for (const s of sides) {
		if (!s) continue;
		const row = rows.find((r) => r[lang].id === s.id);
		const t = target.find((b) => b.id === row?.[other].id);
		if (!row || !t) return;
		const state =
			lang === "zh" ? status(row, s.text, t.text) : status(row, t.text, s.text);
		if (state !== "synced" && !(state === "pinned" && lang === "en"))
			review = true;
		neighbors.push(t.id);
	}
	const index = target.findIndex((t) => t.id === neighbors[0]);
	if (index === -1) return;
	if (neighbors.length === 2 && target[index + 1]?.id !== neighbors[1]) return;
	if ((!sides[0] && index !== 0) || (!sides[1] && index !== target.length - 1))
		return;
	return {
		kind: "insert",
		decision: review ? "review" : "auto",
		edge: sides[1] ? "before" : "after",
		source: added.map((b) => b.id),
		target: neighbors,
	};
}

/** Classify one contiguous edit after leaf-blocks has reconciled identities. */
export function structure(
	rows: Pair[],
	lang: Language,
	before: Segment[],
	after: Segment[],
	target: Segment[],
	edit: Change,
) {
	// A separator inserted inside a paragraph sits exactly between its two descendants.
	const splitting = before.some((b) => touches(b, edit.before));
	const merging = after.some((b) => touches(b, edit.after));
	const prior = affected(before, edit.before, merging).filter(
		(b) => !after.some((n) => n.id === b.id && n.text === b.text),
	);
	const next = affected(after, edit.after, splitting).filter(
		(n) => !before.some((b) => b.id === n.id && b.text === n.text),
	);
	const paired = new Map(rows.map((row) => [row[lang].id, row]));
	const added = next.filter((b) => !paired.has(b.id));
	const removed = prior.filter(
		(b) => paired.has(b.id) && !after.some((n) => n.id === b.id),
	);
	if (!added.length && !removed.length) return;
	if ([...next, ...prior].some((b) => b.copy)) return "conflict";
	if (!removed.length && added.length === next.length)
		return insert(after, target, added, rows, lang) ?? "conflict";
	return replacement(prior, next, target, paired, lang);
}

function replacement(
	prior: Segment[],
	next: Segment[],
	target: Segment[],
	paired: Map<BlockId, Pair>,
	lang: Language,
) {
	const ids = prior.map(
		(b) => paired.get(b.id)?.[lang === "zh" ? "en" : "zh"].id,
	);
	const start = target.findIndex((b) => b.id === ids[0]);
	if (start < 0 || ids.some((id, i) => target[start + i]?.id !== id))
		return "conflict";
	const kind = !next.length
		? "delete"
		: prior.length > next.length
			? "merge"
			: "split";
	if (
		prior.length === next.length ||
		(kind === "merge" && next.length !== 1) ||
		(kind === "split" && prior.length !== 1)
	)
		return "conflict";
	return {
		kind,
		decision: "review",
		source: next.map((b) => b.id),
		target: target.slice(start, start + ids.length).map((b) => b.id),
	} satisfies Plan;
}
