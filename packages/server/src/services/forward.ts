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
		const first = doc.lineAt(r.from).number;
		for (let i = first; i <= last; i++) {
			// A centering wrapper can be stamped on unrelated rows shipped on the prior page.
			if (
				first !== last &&
				/^\s*\\(?:begin|end)\{center\}\s*$/.test(doc.line(i).text)
			)
				continue;
			lines.add(i);
		}
	}
	return [...lines];
}

/** Only expand a missing line to its semantic owner, never to arbitrary nearby prose. */
export function owner(text: string, blocks: Block[], lines: number[]) {
	const doc = Text.of(text.split("\n"));
	const first = lines[0];
	if (!first) return;
	const line = doc.line(first);
	const source = lines.map((n) => doc.line(n).text).join("\n");
	if (/\\(?:bibliography|printbibliography)\b/.test(source))
		return { generated: "main.bbl" };
	const prefix = text.slice(0, line.from);
	if (
		prefix.lastIndexOf("\\begin{abstract}") >
		prefix.lastIndexOf("\\end{abstract}")
	)
		return { generated: "main.abs" };
	if (
		/^\s*\\(?:shorttitle|shortauthors|title|author|affiliation|cortext|date|address)\b/.test(
			source,
		)
	) {
		const title = /^[ \t]*\\maketitle\b/m.exec(text);
		if (title) return { lines: [doc.lineAt(title.index).number] };
	}
	const container = blocks.findLast(
		(b) =>
			b.kind === "environment" &&
			b.range.from <= line.to &&
			b.range.to > line.from,
	);
	if (container) {
		const from = doc.lineAt(container.range.from).number;
		const to = doc.lineAt(container.range.to - 1).number;
		return { lines: Array.from({ length: to - from + 1 }, (_, i) => from + i) };
	}
	if (/^\s*\\label\{/.test(source)) {
		const heading = blocks.findLast(
			(b) => b.kind === "heading" && b.range.to <= line.from,
		);
		if (heading && !prefix.slice(heading.range.to).trim())
			return { lines: [doc.lineAt(heading.range.from).number] };
	}
}
