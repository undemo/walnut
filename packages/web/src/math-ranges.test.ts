import { expect, it } from "vitest";
import { formulas } from "./math-ranges.ts";

it("recognizes inline delimiters and multiline math environments", () => {
	const text = String.raw`先 $a$ 与 \(b\)，再 \begin{equation}
	c=d
\end{equation}。`;
	expect(
		formulas(text).map((f) => [
			f.tex.trim(),
			f.display,
			text.slice(f.from, f.to),
		]),
	).toEqual([
		["a", false, "$a$"],
		["b", false, String.raw`\(b\)`],
		[
			"c=d",
			true,
			String.raw`\begin{equation}
	c=d
\end{equation}`,
		],
	]);
});
it("leaves comments, literals, escaped dollars and unfinished paragraphs as source", () => {
	const text = String.raw`\$ % $comment$
\verb|$code$| \begin{verbatim}$code$\end{verbatim}
$unfinished

$valid$`;
	expect(formulas(text).map((f) => f.tex)).toEqual(["valid"]);
});
