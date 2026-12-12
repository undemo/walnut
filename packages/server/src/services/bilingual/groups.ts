import { insert, type Language, type Pair, structure } from "@leaf/bilingual";
import type { BlockId } from "@leaf/protocol";
import { difference } from "../../workspace/document.ts";
import type { Group } from "./storage.ts";
import {
	current,
	ids,
	other,
	type Plan,
	type Task,
	type View,
} from "./view.ts";

/** Reconstruct from identities only. Current text, positions and review conditions are always read afresh. */
export function rebuild(v: View, rows: Pair[], group: Group): Plan | undefined {
	const { lang, kind } = group;
	const from = v[lang].parts,
		to = v[other(lang)].parts;
	const source = from.filter((b) => group.source.includes(b.id));
	const target = to.filter((b) => group.target.includes(b.id));
	if (!matches(source, group.source) || !matches(target, group.target)) return;
	const plan: Plan = { lang, source, target, structure: kind, review: true };
	if (kind === "delete")
		plan.deleted = rows
			.filter((r) => group.target.includes(r[other(lang)].id))
			.map((r) => r[lang].id);
	if (kind === "insert") {
		const move = insert(from, to, source, rows, lang);
		if (!move?.edge || !matches(target, move.target)) return;
		plan.edge = move.edge;
		plan.review = move.decision === "review";
	}
	if (current(v, plan)) return plan;
}
function matches(parts: { id: BlockId }[], expected: BlockId[]) {
	return (
		parts.length === expected.length &&
		parts.every((b, i) => b.id === expected[i])
	);
}
function identity(p: Plan): Group {
	if (!p.structure) throw Error("expected structural edit");
	return {
		kind: p.structure,
		lang: p.lang,
		source: p.source.map((b) => b.id),
		target: p.target.map((b) => b.id),
	};
}
export function requiresReview(v: View, rows: Pair[], plan: Plan) {
	if (plan.structure !== "insert") return plan.review;
	const fresh = rebuild(v, rows, identity(plan));
	if (!fresh || fresh.edge !== plan.edge) return undefined;
	return fresh.review;
}
export function eligible(v: View, rows: Pair[], plan: Plan, review: boolean) {
	const needed = requiresReview(v, rows, plan);
	return (
		needed !== undefined &&
		(review || ((plan.lang === "en" || !plan.row?.pinned) && !needed))
	);
}
export function remember(
	groups: Group[],
	tasks: Map<BlockId, Task>,
	omit?: Task,
) {
	const next = [...new Set(tasks.values())]
		.filter((t) => t !== omit && t.plan.structure)
		.map((t) => identity(t.plan));
	if (JSON.stringify(groups) === JSON.stringify(next)) return false;
	groups.splice(0, groups.length, ...next);
	return true;
}

function reserve(
	v: View,
	rows: Pair[],
	groups: Group[],
	tasks: Map<BlockId, Task>,
) {
	const plans: Plan[] = [];
	const reserved = new Set<BlockId>();
	for (const group of groups) {
		const plan = rebuild(v, rows, group);
		if (!plan) continue;
		const keys = ids(plan);
		for (const id of keys) reserved.add(id);
		if (!keys.some((id) => tasks.has(id))) plans.push(plan);
	}
	return { plans, reserved };
}

export function changes(
	prev: View,
	v: View,
	rows: Pair[],
	lang: Language,
	groups: Group[],
	tasks: Map<BlockId, Task>,
) {
	const conflicts = new Set<BlockId>();
	const before = prev[lang],
		after = v[lang],
		target = v[other(lang)];
	const { plans, reserved } = reserve(v, rows, groups, tasks);
	difference(before.text, after.text).iterChanges((a, b, c, d) => {
		const edit = { before: { from: a, to: b }, after: { from: c, to: d } };
		const move = structure(
			rows,
			lang,
			before.parts,
			after.parts,
			target.parts,
			edit,
		);
		if (move === "conflict") {
			for (const part of after.parts)
				if (
					!reserved.has(part.id) &&
					part.range.from <= d &&
					part.range.to >= c
				)
					conflicts.add(part.id);
			return;
		}
		if (move) {
			const plan = rebuild(v, rows, { ...move, lang });
			if (plan && !ids(plan).some((id) => reserved.has(id))) plans.push(plan);
		}
	});
	return { plans, conflicts };
}
