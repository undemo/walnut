export interface Formula {
	from: number;
	to: number;
	tex: string;
	display: boolean;
}

const token =
	/%[^\n]*|\\verb\*?([^\sA-Za-z]).*?\1|\\begin\{(verbatim\*?|lstlisting|minted|equation\*?|align\*?|gather\*?|displaymath)\}|\\[()[\]$%\\]|\$\$?/g;

function closing(text: string, from: number, delimiter: string) {
	const blankLine = /\n[ \t]*\n/y;
	for (let i = from; i < text.length; i++) {
		if (text.startsWith(delimiter, i)) return i;
		if (text[i] === "\n") {
			blankLine.lastIndex = i;
			if (blankLine.test(text)) return -1;
		}
		if (text[i] === "%") {
			const next = text.indexOf("\n", i);
			if (next < 0) return -1;
			i = next - 1;
		} else if (text[i] === "\\") i++;
	}
	return -1;
}
export function formulas(text: string): Formula[] {
	const result: Formula[] = [];
	const markers = new RegExp(token);
	for (let m = markers.exec(text); m; m = markers.exec(text)) {
		const start = markers.lastIndex,
			env = m[2],
			opener = m[0];
		const end = env
			? `\\end{${env}}`
			: { $: "$", $$: "$$", "\\(": "\\)", "\\[": "\\]" }[opener];
		if (!end) continue;
		const literal = env && /^(?:verbatim\*?|lstlisting|minted)$/.test(env);
		const stop = literal ? text.indexOf(end, start) : closing(text, start, end);
		if (stop < 0) {
			if (literal) break;
			continue;
		}
		markers.lastIndex = stop + end.length;
		if (literal) continue;
		let tex = text.slice(start, stop);
		if (env?.startsWith("align")) tex = `\\begin{aligned}${tex}\\end{aligned}`;
		if (env?.startsWith("gather"))
			tex = `\\begin{gathered}${tex}\\end{gathered}`;
		result.push({
			from: m.index,
			to: markers.lastIndex,
			tex,
			display: !!env || opener === "$$" || opener === "\\[",
		});
	}
	return result;
}
