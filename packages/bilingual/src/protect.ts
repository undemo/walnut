const marker = /⟦\d+⟧/gu;
const syntax =
	/\n(?:[ \t\r]*\n)+|⟦\d+⟧|\\(?:[A-Za-z@]+\*?|[\s\S])?|\$\$?|%[^\n]*|[{}&#_^~]/gu;
const visible =
	/^\\(?:(?:sub)*section|chapter|part|(?:sub)?paragraph|caption|item|emph|textbf|textit|underline|footnote)\*?(?=$|[ \t[])/;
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

const inline =
	/^(?:\$(?!\$)|\\\(|~|\\[%$&#_{}]|\\(?:[a-zA-Z]*cite[pt]?|[a-zA-Z]*ref)\*?[ \t]*[[{])/;

/** A group resumes after its nested arguments. Paragraphs and other structural
 * boundaries start a new scope even at the same nesting depth. */
function scopes(parts: string[]) {
	const parents: number[] = [];
	let group = 0,
		next = 0;
	return parts.map((part, i) => {
		if (inline.test(part)) return group;
		if (part === "{") {
			parents.push(group);
			group = ++next;
		} else if (part === "}") {
			group = parents.pop() ?? ++next;
		} else if (parts[i + 1] !== "{" || !visible.test(part)) {
			group = ++next;
		}
		return undefined;
	});
}

/** Expose brace and paragraph boundaries without exposing the masked TeX. */
export function markerHints(parts: string[]) {
	const movable: number[] = [];
	const boundaries: Record<string, string> = {};
	for (const [i, part] of parts.entries()) {
		if (inline.test(part)) movable.push(i);
		else if (part === "{" || part === "}" || part.startsWith("\n"))
			boundaries[`⟦${i}⟧`] = part.startsWith("\n") ? "段落" : part;
	}
	return {
		movable: movable.length ? movable : undefined,
		boundaries: Object.keys(boundaries).length ? boundaries : undefined,
	};
}

/** Match the same occurrence within its argument, even for repeated symbols. */
export function mask(text: string | undefined, current: string[]) {
	if (text === undefined) return;
	const old = protect(text);
	const from = scopes(old.parts),
		to = scopes(current);
	const used = new Set<number>();
	let extra = current.length;
	return old.text.replace(/⟦(\d+)⟧/gu, (_, id: string) => {
		const index = Number(id);
		const same = (part: string, i: number) =>
			part === old.parts[index] && !used.has(i);
		let match = current.findIndex(
			(part, i) => same(part, i) && from[index] === to[i],
		);
		if (match === -1) match = current.findIndex(same);
		if (match !== -1) used.add(match);
		return `⟦${match === -1 ? extra++ : match}⟧`;
	});
}

/** Compare visible text slots by brace ID, independent of inline marker order. */
export function argumentProblem(
	source: Protected,
	output: string,
	order = (output.match(marker) ?? []).map((m) => Number(m.slice(1, -1))),
) {
	const input = source.text.split(marker);
	const result = output.split(marker);
	const opens: { id: number; at: number }[] = [];
	for (const [at, i] of order.entries()) {
		const part = source.parts[i];
		if (part === "{") {
			opens.push({ id: i, at });
			if (
				!input[i]?.trim() &&
				visible.test(source.parts[i - 1] ?? "") &&
				(result[at]?.trim() || order[at - 1] !== i - 1)
			)
				return `不要把正文放在命令和参数之间，请移到 ⟦${i}⟧ 后的花括号内。`;
		}
		if (part !== "}") continue;
		const start = opens.pop();
		if (start === undefined) continue;
		if (
			input.slice(start.id + 1, i + 1).some((s) => s.trim()) &&
			!result.slice(start.at + 1, at + 1).some((s) => s.trim())
		)
			return `⟦${start.id}⟧ 和 ⟦${i}⟧ 之间缺少参数正文，请将译文放回括号内。`;
	}
}

export function decode(source: Protected, output: string) {
	const remaining = new Set(source.parts.map((_, i) => `⟦${i}⟧`));
	const order: number[] = [],
		parts: string[] = [];
	for (const mark of output.match(marker) ?? []) {
		const id = Number(mark.slice(1, -1));
		const part = source.parts[id];
		if (part === undefined || mark !== `⟦${id}⟧`)
			return {
				detail: "译文含有未知标记",
				retry: `删除原文没有的占位符 ${mark}。`,
			};
		if (!remaining.delete(mark))
			return {
				detail: "译文重复了公式或命令标记",
				retry: `占位符 ${mark} 只保留一次。`,
			};
		order.push(id);
		parts.push(part);
	}
	if (remaining.size)
		return {
			detail: "译文遗漏了公式或命令标记",
			retry: `缺少占位符 ${[...remaining].join("、")}，请在所在花括号或段落内补齐。`,
		};
	const from = scopes(source.parts),
		to = scopes(parts);
	let fixed = -1;
	for (const [i, id] of order.entries()) {
		if (from[id] !== to[i])
			return {
				detail: "译文中的标记跨越了结构边界",
				retry: `将 ⟦${id}⟧ 放回原来的花括号组或段落内，组内可按译文语序调整。`,
			};
		if (from[id] !== undefined) continue;
		if (id < fixed)
			return {
				detail: "译文改变了 TeX 结构",
				retry: `结构标记 ⟦${id}⟧ 应在 ⟦${fixed}⟧ 前。`,
			};
		fixed = id;
	}
	const problem = argumentProblem(source, output, order);
	if (problem)
		return { detail: "译文把命令中的文字移出了花括号", retry: problem };
	const text = output.replace(
		marker,
		(m) => source.parts[Number(m.slice(1, -1))] ?? "",
	);
	const checked = protect(text);
	let index = 0;
	const canonical = output.replace(marker, () => `⟦${index++}⟧`);
	if (
		checked.text !== canonical ||
		checked.parts.some((part, i) => parts[i] !== part)
	)
		return { detail: "译文改变了 TeX 结构", retry: "请保留原文的 TeX 结构。" };
	return { text };
}

export function restore(source: Protected, output: string) {
	return decode(source, output).text;
}

/** Paired edits supply raw TeX instead of numbered placeholders. */
export function sameStructure(original: string, translation: string) {
	const source = protect(original);
	return restore(source, mask(translation, source.parts) ?? "") === translation;
}
