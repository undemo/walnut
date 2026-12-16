import type { Segment } from "./alignment.ts";
import { mask, protect, restore } from "./protect.ts";

// Consume only layout arguments. A box's final argument and ordinary table
// cells may contain prose or numbers, even when the outer block is copied.
function content(text: string) {
	return text
		.replace(/(?<!\\)%[ \t]*\n/g, " ")
		.replace(
			/\\begin\{(figure|table)\*?\}(?:\s*\[[!htbpH]+\])?/g,
			"\\begin{$1}",
		)
		.replace(/\\end\{(figure|table)\*?\}/g, "\\end{$1}")
		.replace(/\\includegraphics\*?\s*\[[^\]]*\]/g, "\\includegraphics")
		.replace(
			/\\(?:parbox|scalebox|hspace|vspace|raisebox)\*?(?:\s*\[[^\]]*\])*\s*\{[^{}]*\}/g,
			"",
		)
		.replace(
			/\\(?:resizebox|rule)\*?(?:\s*\[[^\]]*\])?\s*\{[^{}]*\}\s*\{[^{}]*\}/g,
			"",
		)
		.replace(/\\makebox\b(?:\s*\[[^\]]*\])*/g, "")
		.replace(
			/(\\begin\{(?:minipage|tabular\*)\}|[pmb])\{[^{}]*\\(?:column|text|line)width\}/g,
			"$1",
		)
		.replace(
			/\\(?:centering|raggedright|raggedleft|hfill|vfill|small|footnotesize|scriptsize|tiny|normalsize)\b/g,
			"",
		)
		.replace(/[{}]/g, "")
		.replace(/\s+/g, " ")
		.trim();
}

function formatProse(before: string, after: string, translation: string) {
	if (before === after) return translation;
	const old = protect(before),
		next = protect(after);
	if (old.text !== next.text || content(before) !== content(after)) return;
	const translated = mask(translation, old.parts);
	if (translated !== undefined) return restore(next, translated);
}

/** Apply the new wrapper around the existing translations, in source order.
 * Never infer a translation for a changed caption or other prose. */
export function applyLayout(
	text: string,
	edited: Segment[],
	before: Segment[],
	translated: Segment[],
) {
	if (edited.length !== before.length || edited.length !== translated.length)
		return;
	let result = "",
		cursor = 0;
	for (const [i, part] of edited.entries()) {
		const source = before[i],
			target = translated[i];
		if (
			!source ||
			!target ||
			source.kind !== part.kind ||
			target.kind !== part.kind
		)
			return;
		if (part.copy) {
			if (
				!source.copy ||
				source.text !== target.text ||
				content(part.text) !== content(source.text)
			)
				return;
		} else {
			const value = formatProse(source.text, part.text, target.text);
			if (value === undefined) return;
			result += text.slice(cursor, part.range.from) + value;
			cursor = part.range.to;
		}
	}
	return result + text.slice(cursor);
}
