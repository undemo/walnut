import { Text } from "@codemirror/state";
import { type Block, LeafError, type TextRange } from "@leaf/protocol";

function touched(doc: Text, blocks: Block[], { from, to }: TextRange) {
	if (from !== to) {
		const matches = blocks.filter(({ range: r }) => r.from < to && from < r.to);
		// A selection confined to a caption belongs to it, not the enclosing float.
		const child = matches.find(
			({ kind, range: r }) =>
				kind !== "environment" && r.from <= from && to <= r.to,
		);
		return child ? [child] : matches;
	}
	// Prefer the innermost block, including the caret after its last character.
	const containing = blocks.filter(
		({ range: r }) => r.from <= from && from <= r.to,
	);
	const line = doc.lineAt(from);
	const block =
		containing.findLast((b) => b.kind !== "environment") ??
		containing.at(-1) ??
		blocks.find(({ range: r }) => r.from <= line.to && line.from < r.to);
	return block ? [block] : [];
}

/** Expand the editor's half-open UTF-16 range to the lines of its semantic blocks. */
export function blockLines(text: string, blocks: Block[], range: TextRange) {
	if (range.to > text.length)
		throw new LeafError("invalid_params", "源码范围越界");
	const doc = Text.of(text.split("\n"));
	const lines = new Set<number>();
	for (const { range: r } of touched(doc, blocks, range)) {
		const last = doc.lineAt(r.to - 1).number;
		for (let i = doc.lineAt(r.from).number; i <= last; i++) lines.add(i);
	}
	return [...lines];
}
