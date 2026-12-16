import { expect, test } from "vitest";
import { applyLayout } from "./layout.ts";
import { sample } from "./sample.ts";

const source =
	"\\begin{figure}[ht]\n\\includegraphics[width=1.1\\linewidth]{plot}\n\\end{figure}";
function environment(text: string) {
	return { ...sample(1, text), kind: "environment" as const, copy: true };
}

test("floating parameters and a box around the same image are layout edits", () => {
	const edited =
		"\\begin{figure}[!t]\n\\parbox{.95\\linewidth}{\\includegraphics[width=\\linewidth]{plot}}\n\\end{figure}";
	const before = [environment(source)];
	expect(applyLayout(edited, [environment(edited)], before, before)).toBe(
		edited,
	);
});

test("copied table cells and text inside boxes are not layout arguments", () => {
	for (const body of [
		"\\begin{tabular}{c}{12mm}\\end{tabular}",
		"\\parbox{\\linewidth}{12mm}",
	]) {
		const before = [environment(body)];
		const edited = body.replace("12mm", "13mm");
		expect(
			applyLayout(edited, [environment(edited)], before, before),
		).toBeUndefined();
	}
});

test("changing an inline image width preserves translated prose", () => {
	const input = "Plot \\includegraphics[width=2cm]{plot}";
	const edited = input.replace("2cm", "1cm");
	expect(
		applyLayout(
			edited,
			[sample(1, edited)],
			[sample(1, input)],
			[sample(2, input.replace("Plot", "图"))],
		),
	).toBe(edited.replace("Plot", "图"));
});
