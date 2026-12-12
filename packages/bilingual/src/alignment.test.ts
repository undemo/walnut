import { expect, test } from "vitest";
import { link, rebind, segments, skeleton, structure } from "./alignment.ts";
import { sample } from "./sample.ts";
import { pair } from "./state.ts";

const one = sample(1, "第一次"),
	two = sample(2, "第二次", 5);
const a = sample(3, "first"),
	b = sample(4, "second", 7);
const rows = [pair(one, a), pair(two, b)];
const before = [one, two],
	target = [a, b];
const section = (from: number, to: number) => ({ from, to });
const gap = section(3, 3);
const added = sample(5, "新段", 5);
const after = [one, added, sample(2, "第二次", 9)];
const edit = { before: gap, after: section(3, 7) };

test("cold IDs can rebind only with one exact orphan and a surviving peer", () => {
	const rows = [pair(one, a)];
	rebind(
		rows,
		[
			{ ...one, id: two.id },
			{ ...one, id: added.id },
		],
		[a],
	);
	expect(rows[0]?.zh.id).toBe(one.id);
	rebind(rows, [{ ...one, id: two.id }], [a]);
	expect(rows[0]?.zh.id).toBe(two.id);
});
test("insert between two exact pairs and require review when a neighbor changes", () => {
	expect(structure(rows, "zh", before, after, target, edit)).toEqual({
		kind: "insert",
		decision: "auto",
		edge: "before",
		source: [added.id],
		target: [a.id, b.id],
	});
	for (const en of [[a, { ...b, text: "updated" }], target]) {
		const pairs = en === target ? [pair(one, a, true), pair(two, b)] : rows;
		expect(structure(pairs, "zh", before, after, en, edit)).toMatchObject({
			decision: "review",
		});
	}
	expect(structure(rows, "zh", before, after, [b, a], edit)).toBe("conflict");
	expect(structure(rows.slice(1), "zh", before, after, target, edit)).toBe(
		"conflict",
	);
});

test("insert at file boundaries using one pair", () => {
	const front = structure(rows.slice(1), "zh", [two], [one, two], [b], {
		before: section(0, 0),
		after: section(0, 5),
	});
	const end = structure(rows.slice(0, 1), "zh", [one], [one, two], [a], {
		before: gap,
		after: section(3, 8),
	});
	expect(front).toMatchObject({
		edge: "before",
		target: [b.id],
		decision: "auto",
	});
	expect(end).toMatchObject({
		edge: "after",
		target: [a.id],
		decision: "auto",
	});
});

test("review deletion in either direction", () => {
	expect(
		structure(rows, "zh", before, [one], target, {
			before: section(3, 8),
			after: gap,
		}),
	).toMatchObject({ kind: "delete", decision: "review", target: [b.id] });
	expect(
		structure(rows, "en", target, [a], before, {
			before: section(5, 13),
			after: section(5, 5),
		}),
	).toMatchObject({ kind: "delete", decision: "review", target: [two.id] });
});

test("a separator changes the whole paired span exactly once", () => {
	const whole = sample(1, one.text + two.text);
	const merged = structure(rows, "zh", before, [whole], target, {
		before: section(3, 5),
		after: gap,
	});
	expect(merged).toEqual({
		kind: "merge",
		decision: "review",
		source: [one.id],
		target: [a.id, b.id],
	});
	const split = structure([pair(whole, a)], "zh", [whole], before, [a], {
		before: gap,
		after: section(3, 5),
	});
	expect(split).toEqual({
		kind: "split",
		decision: "review",
		source: [one.id, two.id],
		target: [a.id],
	});
});

test("ordinary edits and moves keep the pair", () => {
	expect(
		structure(rows, "zh", before, [two, one], target, {
			before: section(0, 8),
			after: section(0, 8),
		}),
	).toBeUndefined();
	expect(
		structure(rows, "zh", before, [{ ...one, text: "这是" }], target, {
			before: section(0, 3),
			after: section(0, 2),
		}),
	).toBeUndefined();
});

test("only skeletons permit positional pairing", () => {
	expect(link([one], [a, b], "zh")).toBeUndefined();
	expect(link([one], [{ ...a, kind: "heading" }], "zh")).toBeUndefined();
	expect(link([one], [a], "zh")?.[0]).toMatchObject({ untranslated: "zh" });
	const input = "\\section{声学}\n\n回声 $y$";
	const heading = { ...sample(1, "\\section{声学}"), kind: "heading" as const };
	expect(
		skeleton(input, [heading, sample(2, "回声 $y$", heading.text.length + 2)]),
	).toBe("\\section{Pending}\n\nPending $y$");
	expect(skeleton("图", [{ ...one, copy: true }])).toBeUndefined();
});

test("a figure's outer comparison excludes the caption", () => {
	const raw = "\\begin{figure}\\caption{Title}\\end{figure}";
	const figure = { ...sample(1, raw), kind: "environment" as const, hash: "" };
	const caption = {
		...sample(2, "\\caption{Title}", 14),
		kind: "caption" as const,
		hash: "",
	};
	expect(segments([figure, caption], raw)).toMatchObject([
		{ text: "\\begin{figure}\\end{figure}", copy: true },
		{ text: "\\caption{Title}", copy: false },
	]);
});
