import type { Direction, Term } from "@leaf/protocol";

function tokens(text: string) {
	return Array.from(
		text.matchAll(/⟦\d+⟧|[\p{Script=Latin}\d]+|[^\s]/gu),
		(m) => ({
			text: m[0],
			start: m.index,
			end: m.index + m[0].length,
			word: /^[\p{Script=Han}\p{Script=Latin}\d]/u.test(m[0]),
		}),
	);
}
type Tokens = ReturnType<typeof tokens>;

/** Only allocate the LCS matrix for the middle of the two blocks. */
function* matches(a: Tokens, b: Tokens) {
	let start = 0,
		n = a.length,
		m = b.length;
	while (start < n && a[start]?.text === b[start]?.text) {
		yield [start, start] as const;
		start++;
	}
	while (n > start && m > start && a[n - 1]?.text === b[m - 1]?.text) {
		n--;
		m--;
	}
	const stride = m - start + 1;
	const lengths = new Uint16Array((n - start + 1) * stride);
	for (let i = n - 1; i >= start; i--) {
		for (let j = m - 1; j >= start; j--) {
			const at = (i - start) * stride + j - start;
			lengths[at] =
				a[i]?.text === b[j]?.text
					? 1 + (lengths[at + stride + 1] ?? 0)
					: Math.max(lengths[at + stride] ?? 0, lengths[at + 1] ?? 0);
		}
	}
	let i = start,
		j = start;
	while (i < n && j < m) {
		const at = (i - start) * stride + j - start;
		if (a[i]?.text === b[j]?.text) yield [i++, j++] as const;
		else if ((lengths[at + stride] ?? 0) >= (lengths[at + 1] ?? 0)) i++;
		else j++;
	}
	while (n <= a.length) yield [n++, m++] as const;
}

function count(parts: Tokens) {
	return parts.filter((t) => t.word).length;
}

type Edit = { from: string; to: string; left: string; right: string };
const stops = /[。！？!?]|\.(?=\s|$)/gu;
function sentences(text: string) {
	return text.match(stops)?.length ?? 0;
}

export function compare(previous: string, current: string) {
	const a = tokens(previous),
		b = tokens(current);
	const edits: Edit[] = [],
		positions: number[] = [];
	let i = 0,
		j = 0,
		size = 0;
	for (const [p, q] of matches(a, b)) {
		const start = a[i - 1]?.end ?? 0,
			end = a[p]?.start ?? previous.length;
		const old = previous.slice(start, end);
		const next = current.slice(b[j - 1]?.end ?? 0, b[q]?.start);
		if (old !== next) {
			const from = old.trim(),
				to = next.trim();
			edits.push({
				from: from || to ? from : old,
				to: from || to ? to : next,
				left: previous.slice(a[Math.max(0, i - 3)]?.start ?? 0, start),
				right: previous.slice(end, a[p + 2]?.end),
			});
			positions.push(sentences(previous.slice(0, start)));
			size += Math.max(count(a.slice(i, p)), count(b.slice(j, q)));
		}
		i = p + 1;
		j = q + 1;
	}
	const total = sentences(previous);
	return {
		edits,
		positions,
		total: total === sentences(current) ? total : -1,
		size,
		fraction: size / Math.max(1, count(a), count(b)),
	};
}

function describe(edit: Edit) {
	return `${edit.from || "∅"}→${edit.to || "∅"}`;
}

export function reviewReason(
	from: ReturnType<typeof compare>,
	target: string,
	output: string,
	direction: Direction,
	terms: Term[],
) {
	const forward = direction === "zh-to-en";
	const to = compare(target, output);
	if (from.edits.length === 1 && from.size <= (forward ? 4 : 2)) {
		if (from.total > 0 && from.total === to.total) {
			const other = to.edits.filter(
				(_, i) => to.positions[i] !== from.positions[0],
			);
			if (other.length)
				return `${other.map(describe).join("、")} 不对应原文改动，请保持原样。`;
		}
		if (to.size <= (forward ? 3 : 8)) return;
		const inserted = to.edits
			.map((e) => e.to)
			.join("")
			.replace(/\s/g, "")
			.toLowerCase();
		if (
			terms.some(
				(t) =>
					inserted === (forward ? t.en : t.zh).replace(/\s/g, "").toLowerCase(),
			)
		)
			return;
	} else if (to.fraction <= Math.max(0.25, 2 * from.fraction)) return;
	return (
		"改动过多：" +
		to.edits.map(describe).join("、") +
		"。仅改与 change 对应的词。"
	);
}
