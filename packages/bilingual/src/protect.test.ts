import { expect, test } from "vitest";
import { protect, restore } from "./protect.ts";

test.each([
	"emph",
	"textbf",
	"textit",
	"underline",
	"footnote",
])("translate prose inside %s, preserve nested syntax", (name) => {
	const raw =
		"\\" +
		name +
		"{原文 \\emph{内文} \\cite{x} \\ref{a} \\label{b} \\texttt{code}}";
	const p = protect(raw);
	expect(p.text).toContain("原文");
	expect(p.text).not.toMatch(/code|cite|emph/);
	expect(
		restore(p, p.text.replace("原文", "text").replace("内文", "inner")),
	).toBe(raw.replace("原文", "text").replace("内文", "inner"));
});

test("arbitrary TeX, literal markers and unfinished keystrokes round trip", () => {
	const chunks = [
		"\\cite[p.~2]{a,b}",
		"\\ref{中文}",
		"\\foo{a{b}\\}}",
		"$x\\$y$",
		"$$x$$",
		"\\(x\\)",
		"% {\n",
		"⟦0⟧",
		"⟦2",
		"⟧",
		"{",
		"}",
		"\\",
		"$",
		"[",
		"]",
		"\\chapter*{题名}",
		"🐚",
		"\n",
		"\r\n",
		"\0",
	];
	let seed = 9727;
	function random(n: number) {
		seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
		return seed % n;
	}
	for (let i = 0; i < 2000; i++) {
		const input = Array.from({ length: random(40) }, () =>
			random(3)
				? chunks[random(chunks.length)]
				: String.fromCharCode(random(65536)),
		).join("");
		const masked = protect(input);
		expect(restore(masked, masked.text)).toBe(input);
	}
});

test("hide entire references, nested macros, math, and verbatim comments", () => {
	const source = protect(
		"See \\cite[Ch.~2]{a,b}~\\ref{r} \\label{k} $x_2$ \\(q\\) \\m{a{b}} % hello\n\\section{Start}",
	);
	expect(source.text).toBe(
		"See ⟦0⟧⟦1⟧⟦2⟧ ⟦3⟧ ⟦4⟧ ⟦5⟧ ⟦6⟧ ⟦7⟧\n⟦8⟧⟦9⟧Start⟦10⟧",
	);
	expect(restore(source, source.text.replace("Start", "开头"))).toContain(
		"\\section{开头}",
	);
});

test.each([
	"⟦0⟧",
	"⟦0⟧⟦1⟧⟦1⟧",
	"⟦1⟧⟦0⟧",
	"⟦0⟧⟦1⟧\\input{x}",
	"⟦0⟧$a$⟦1⟧",
	"⟦0⟧⟦1⟧⟦42⟧",
])("reject damaged syntax %s", (out) => {
	expect(restore(protect("\\ref{a}$b$"), out)).toBeUndefined();
});
test.each([
	"$x",
	"\\cite{a",
	"\\[a",
	"text}",
	"\\foo[abc",
])("reject incomplete draft %s", (input) => {
	expect(protect(input).complete).toBe(false);
});

test("keep nested text inside braces and preserve list paragraph boundaries", () => {
	const wrapped = protect("\\caption[Short]{A \\emph{word}}");
	expect(restore(wrapped, "⟦0⟧⟦1⟧词⟦2⟧⟦3⟧⟦4⟧⟦5⟧")).toBeUndefined();
	expect(restore(protect("\\section{Title}"), "⟦0⟧⟦1⟧⟦2⟧标题")).toBeUndefined();
	const list = protect("\\item A\n\nB");
	expect(list.text).toBe("⟦0⟧ A⟦1⟧B");
	expect(restore(list, "⟦0⟧ 甲⟦1⟧乙")).toBe("\\item 甲\n\n乙");
});
