const marker = /⟦\d+⟧/gu;
const syntax = /⟦\d+⟧|\\(?:[A-Za-z@]+\*?|[\s\S])?|\$\$?|%[^\n]*|[{}&#_^~]/gu;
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

/** Reject missing, forged, repeated or reordered syntax before substituting any source. */
export function restore(source: Protected, output: string): string | undefined {
	let index = 0;
	const raw = output.replace(marker, (m) => {
		if (m !== `⟦${index}⟧`) return "";
		return source.parts[index++] ?? "";
	});
	if (index !== source.parts.length) return;
	const checked = protect(raw);
	if (
		checked.text === output &&
		checked.parts.every((part, i) => source.parts[i] === part)
	)
		return raw;
}
