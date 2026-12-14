const marker = /⟦\d+⟧/gu;
const syntax =
	/\n(?:[ \t\r]*\n)+|⟦\d+⟧|\\(?:[A-Za-z@]+\*?|[\s\S])?|\$\$?|%[^\n]*|[{}&#_^~]/gu;
const visible =
	/^\\(?:(?:sub)*section|chapter|part|(?:sub)?paragraph|caption|item|emph|textbf|textit|underline|footnote)\*?$/;
const mathEnd = new Map([
	["$", "$"],
	["$$", "$$"],
	["\\(", "\\)"],
	["\\[", "\\]"],
]);

type Protected = { text: string; parts: string[]; complete: boolean };

function delimited(raw: string, start: number, end: string) {
	const open = raw[start];
	let depth = 1;
	for (let i = start + 1; i < raw.length; i++) {
		if (raw[i] === "\\") {
			i++;
			continue;
		}
		if (raw[i] === open) depth++;
		if (raw[i] === end && --depth === 0) return i + 1;
	}
	return -1;
}

function commandEnd(raw: string, start: number, token: string) {
	let pos = start + token.length;
	const close = mathEnd.get(token);
	if (close) {
		while (pos < raw.length) {
			if (raw.startsWith(close, pos)) return pos + close.length;
			pos += raw[pos] === "\\" ? 2 : 1;
		}
		return -1;
	}
	if (!/^\\[A-Za-z@]/.test(token)) return pos;
	while (pos < raw.length) {
		const next = pos + (raw.slice(pos).match(/^[ \t]*/)?.[0].length ?? 0);
		const c = raw[next];
		if (c !== "[" && (c !== "{" || visible.test(token))) break;
		pos = delimited(raw, next, c === "[" ? "]" : "}");
		if (pos === -1) return -1;
	}
	return pos;
}

/** Mask TeX syntax, including literal markers. Incomplete drafts still round-trip. */
export function protect(raw: string): Protected {
	const scan = new RegExp(syntax);
	const parts: string[] = [];
	let pos = 0,
		text = "",
		depth = 0,
		complete = true;
	for (let match = scan.exec(raw); match; match = scan.exec(raw)) {
		const token = match[0];
		if (token === "{") depth++;
		if (token === "}" && --depth < 0) complete = false;
		const end = commandEnd(raw, match.index, token);
		if (end < 0 || token === "\\") complete = false;
		const to = end < 0 ? raw.length : end;
		text += `${raw.slice(pos, match.index)}⟦${parts.length}⟧`;
		parts.push(raw.slice(match.index, to));
		pos = to;
		scan.lastIndex = pos;
	}
	return {
		text: text + raw.slice(pos),
		parts,
		complete: complete && depth === 0,
	};
}

/** Compare visible text slots without interpreting translated words as TeX. */
export function argumentProblem(source: Protected, output: string) {
	const input = source.text.split(marker);
	const result = output.split(marker);
	if (input.length !== result.length) return;
	const opens: number[] = [];
	for (const [i, part] of source.parts.entries()) {
		if (part === "{") {
			opens.push(i);
			if (
				!input[i]?.trim() &&
				result[i]?.trim() &&
				source.parts[i - 1]?.startsWith("\\")
			)
				return `不要把正文放在命令和参数之间，请移到 ⟦${i}⟧ 后的花括号内。`;
		}
		if (part !== "}") continue;
		const start = opens.pop();
		if (start === undefined) continue;
		const content = (pieces: string[]) =>
			pieces
				.slice(start + 1, i + 1)
				.join("")
				.trim();
		if (content(input) && !content(result))
			return `⟦${start}⟧ 和 ⟦${i}⟧ 之间缺少参数正文，请将译文放回括号内。`;
	}
}

/** Reject missing, forged, repeated or reordered syntax before substituting any source. */
export function restore(source: Protected, output: string): string | undefined {
	let index = 0;
	const raw = output.replace(marker, (m) => {
		if (m !== `⟦${index}⟧`) return "";
		return source.parts[index++] ?? "";
	});
	if (index !== source.parts.length || argumentProblem(source, output)) return;
	const checked = protect(raw);
	if (
		checked.text === output &&
		checked.parts.every((part, i) => source.parts[i] === part)
	)
		return raw;
}
