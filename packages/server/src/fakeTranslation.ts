import { execFileSync } from "node:child_process";
import { cp, readFile, writeFile } from "node:fs/promises";

import { fauxProvider } from "@earendil-works/pi-ai";
import { translator } from "@leaf/agent";

export function fakeTranslator() {
	return fauxProvider({
		provider: translator.provider,
		models: [translator],
		tokensPerSecond: 100000,
	});
}

export async function preparePaper(root: string) {
	await cp("fixtures/en-ieee", root, { recursive: true });
	execFileSync("git", ["init", "-q", root]);
	const path = `${root}/sections/study1.tex`;
	const text = await readFile(path, "utf8");
	await writeFile(
		path,
		text.replace(
			"Field names",
			"For $E=0$, see Eq.~\\ref{eq:excess}. Field names",
		),
	);
}

export const initial =
	"背阴的墙面产生较弱的第二次回波。我们在标注直达声时保留这次回波。";
export const added = "两个记录仪同时记录。";
export const translated = "Two recorders start together.";

export function fakeTranslation(input: string) {
	const {
		items,
		direction,
	}: { direction: string; items: { source: string; target?: string }[] } =
		JSON.parse(input);
	const result = items.map(({ source, target }) => {
		if (direction === "zh-to-en") {
			if (source === added) return translated;
			if (target)
				return target.replace(
					/weaker|stronger|brighter/,
					source.includes("明亮") ? "brighter" : "stronger",
				);
			return source.replace(/[\p{Script=Han}。]+/gu, "Translated paragraph.");
		}
		if (source.startsWith("The shaded wall"))
			return source.includes("brighter")
				? initial.replace("较弱", "明亮")
				: initial;
		return source.replace(/[a-z]+/gi, "声");
	});
	return JSON.stringify(result);
}
