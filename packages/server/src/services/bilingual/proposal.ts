import { randomUUID } from "node:crypto";
import { type Pair, pair, type Request, type Segment } from "@leaf/bilingual";
import {
	type Anchor,
	LeafError,
	type Patch,
	type PatchView,
	patchId,
} from "@leaf/protocol";
import type { Workspace } from "../../workspace/workspace.ts";
import type { Position } from "./agent.ts";
import { current, other, type Plan, read, type View, view } from "./view.ts";

export type TranslationProposal = {
	patch: Patch;
	range: (loc: Position) => Promise<Position["range"] | undefined>;
	valid: () => boolean;
	update: (item: PatchView) => Promise<void>;
};

export function requests(v: View, plan: Plan): Request[] {
	const { row, lang, target } = plan;
	const parts = v.en.parts;
	const start = parts.findIndex(
		(b) => b.id === (lang === "zh" ? target : plan.source)[0]?.id,
	);
	const offset =
		lang === "zh" && plan.edge
			? start + (plan.edge === "after" ? 1 : target.length - 1)
			: start;
	const before = parts[offset - 1]?.text,
		after =
			parts[
				offset +
					(plan.edge && lang === "zh"
						? 0
						: (lang === "zh" ? target : plan.source).length)
			]?.text;
	const baseline = row?.[other(lang)].text;
	const draft = target[0]?.text;
	return plan.source.map(({ text: source }) => ({
		source,
		...(row && !row.untranslated && draft
			? {
					previous: row[lang].text,
					target: draft,
					...(baseline && baseline !== draft ? { baseline } : {}),
				}
			: {}),
		...(before ? { before } : {}),
		...(after ? { after } : {}),
	}));
}

function anchor(b: Segment): Anchor {
	return { path: b.path, blockId: b.id, quote: "", prefix: "", suffix: "" };
}

function span(parts: Segment[], edge: Plan["edge"]) {
	const first = parts[0],
		last = parts.at(-1);
	if (!first || !last) throw new LeafError("anchor_lost", "目标段落丢失");
	const point = edge === "before" ? last.range.from : first.range.to;
	return edge
		? { from: point, to: point }
		: { from: first.range.from, to: last.range.to };
}

function replacePairs(rows: Pair[], plan: Plan, newParts: Segment[]) {
	if (newParts.length !== plan.source.length)
		throw new LeafError("invalid_structure", "译文块数不匹配");
	const affected = new Set(
		[...plan.source, ...(plan.edge ? [] : plan.target)].map((b) => b.id),
	);
	const removed = rows.filter(
		(row) => affected.has(row.en.id) || affected.has(row.zh.id),
	);
	const pinned = removed.some((row) => row.pinned);
	for (const row of removed) rows.splice(rows.indexOf(row), 1);
	for (const [i, s] of plan.source.entries()) {
		const t = newParts[i];
		if (t)
			rows.push(plan.lang === "zh" ? pair(s, t, pinned) : pair(t, s, pinned));
	}
}

type Hooks = {
	valid: (latest?: View) => boolean;
	saved: (v: View, apply: (rows: Pair[]) => void) => void;
	changed: TranslationProposal["update"];
};
function locate(ws: Workspace, v: View, plan: Plan, hooks: Hooks) {
	const to = other(plan.lang),
		target = v[to];
	let position = span(
			target.parts.filter((b) => plan.target.some((t) => t.id === b.id)),
			plan.edge,
		),
		sourceVersion = v[plan.lang].version;
	const before = target.text.slice(position.from, position.to);
	const valid = () =>
		hooks.valid() && ws.version(v[plan.lang].path) === sourceVersion;

	return {
		before,
		valid,
		get position() {
			return position;
		},
		range: async (loc: Position) => {
			const latest = await view(ws, v.en.path);
			if (
				!hooks.valid(latest) ||
				!current(latest, plan) ||
				latest[to].version !== loc.version
			)
				return;
			sourceVersion = latest[plan.lang].version;
			const parts = latest[to].parts.filter((b) =>
				plan.target.some((t) => t.id === b.id),
			);
			position = span(parts, plan.edge);
			return position;
		},
	};
}
function buildPatch(
	plan: Plan,
	output: string[],
	before: string,
): TranslationProposal["patch"] {
	const first = plan.edge === "before" ? plan.target.at(-1) : plan.target[0];
	if (!first) throw new LeafError("anchor_lost", "目标段落丢失");
	const text = output.join("\n\n");
	const after =
		plan.edge === "before"
			? `${text}\n\n`
			: plan.edge === "after"
				? `\n\n${text}`
				: text;

	return {
		id: patchId.parse(randomUUID()),
		origin: "translator",
		anchor: anchor(first),
		createdAt: Date.now(),
		before,
		after,
		structure: plan.structure,
		status: "proposed",
	};
}
/** Capture both sides of a translation. Recheck before writing even when a model ignores cancellation. */
export function proposal(
	ws: Workspace,
	v: View,
	plan: Plan,
	output: string[],
	hooks: Hooks,
): TranslationProposal {
	const binding = locate(ws, v, plan, hooks);
	const patch = buildPatch(plan, output, binding.before);
	return {
		patch,
		valid: binding.valid,
		range: binding.range,
		update: async (item) => {
			if (item.patch.status === "accepted") {
				const side = other(plan.lang);
				const target = await read(ws, v[side].path);
				const result = { ...v, [side]: target };
				const { from } = binding.position;
				const end = from + patch.after.length;
				const inserted = result[other(plan.lang)].parts.filter(
					(b) => b.range.from >= from && b.range.to <= end && !b.copy,
				);
				hooks.saved(result, (rows) => replacePairs(rows, plan, inserted));
			}
			await hooks.changed(item);
		},
	};
}
