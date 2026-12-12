import { type Block, blockId, filePath } from "@leaf/protocol";
import { expect, it } from "vitest";
import { blockLines } from "./forward.ts";

function span(
	from: number,
	to: number,
	kind: Block["kind"] = "paragraph",
): Block {
	return {
		path: filePath.parse("chapter.tex"),
		id: blockId.parse("b_01JF0000000000000000000000"),
		hash: "",
		kind,
		range: { from, to },
	};
}
const text = "甲🙂\n乙\n丙\n\n丁\n戊";
const blocks = [span(0, 7), span(9, 12)];
it("expands a UTF-16 caret or partial selection to every line of a paragraph", () => {
	for (const range of [
		{ from: 4, to: 4 },
		{ from: 4, to: 5 },
		{ from: 7, to: 7 },
	])
		expect(blockLines(text, blocks, range)).toEqual([1, 2, 3]);
});
it("includes both touched paragraphs but excludes the blank line and an exclusive end", () => {
	expect(blockLines(text, blocks, { from: 4, to: 10 })).toEqual([
		1, 2, 3, 5, 6,
	]);
	expect(blockLines(text, blocks, { from: 4, to: 9 })).toEqual([1, 2, 3]);
	expect(blockLines(text, blocks, { from: 8, to: 8 })).toEqual([]);
});
it("selects a caption inside a float and includes all lines of an equation or list item", () => {
	const nested = [span(0, 7, "environment"), span(4, 5, "caption")];
	expect(blockLines(text, nested, { from: 4, to: 5 })).toEqual([2]);
	expect(blockLines(text, nested, { from: 5, to: 5 })).toEqual([2]);
	for (const kind of ["equation", "list-item"] as const)
		expect(blockLines(text, [span(0, 7, kind)], { from: 4, to: 4 })).toEqual([
			1, 2, 3,
		]);
});
it("rejects offsets past the current document", () => {
	expect(() => blockLines(text, blocks, { from: 10, to: 13 })).toThrow("越界");
});
