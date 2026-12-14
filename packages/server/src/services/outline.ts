import { posix } from "node:path";
import {
	type Block,
	type FilePath,
	LeafError,
	type Result,
	texPath,
} from "@leaf/protocol";
import type { Workspace } from "../workspace/workspace.ts";
import type { FileSync } from "./bilingual/file.ts";
import { paired } from "./bilingual/selection.ts";
import type { BilingualService } from "./bilingual/service.ts";

type Outline = Result<"project.outline">;
type Heading = Outline["items"][number];
const levels = [
	"part",
	"chapter",
	"section",
	"subsection",
	"subsubsection",
	"paragraph",
	"subparagraph",
];

function title(raw: string) {
	return /^\\(\w+)\*?\s*(?:\[[^\]]*\])?\{([\s\S]*)\}$/.exec(raw)?.[2] ?? raw;
}

function headings(
	path: FilePath,
	version: number,
	text: string,
	blocks: Block[],
	file?: FileSync,
) {
	const entries = file?.entries() ?? [];
	const result: Heading[] = [];
	for (const block of blocks) {
		if (block.kind !== "heading") continue;
		const { id, range } = block;
		const raw = text.slice(range.from, range.to);
		const zh = paired(file, id);
		result.push({
			id,
			range,
			path,
			version,
			level: levels.indexOf(/^\\(\w+)/.exec(raw)?.[1] ?? "") + 1,
			title: title(raw),
			zhTitle: zh && title(zh.text),
			line: text.slice(0, range.from).split("\n").length,
			pending: false,
		});
	}
	for (const entry of entries) {
		if (
			!entry.en ||
			!["pending", "conflict", "zh-stale"].includes(entry.status)
		)
			continue;
		const pos = entry.en.range.from;
		const section = result.findLast((h) => h.range.from <= pos);
		if (section) section.pending = true;
	}
	return result;
}

// Only literal TeX paths in the workspace inventory can introduce another file.
const commands =
	/%[^\n]*|\\(?:\\|%|verb\*?([^\sA-Za-z]).*?\1|begin\{(verbatim\*?|lstlisting|minted|comment)\}[\s\S]*?\\end\{\2\}|(label|input|include)\s*\{([^{}]+)\}|input\s+([^\s%{}]+)|end\{document\})/g;

function references(
	text: string,
	path: FilePath,
	blocks: Block[] = [],
	labels?: Outline["labels"],
) {
	const children: { from: number; path: FilePath }[] = [];
	for (const m of text.matchAll(commands)) {
		if (m[0] === "\\end{document}") break;
		const key = (m[4] ?? m[5])?.trim();
		if (!key) continue;
		if (m[3] === "label") {
			if (!labels) continue;
			const block = blocks.find(
				(b) =>
					b.kind === "equation" &&
					b.range.from <= m.index &&
					m.index < b.range.to,
			);
			const source = block
				? text.slice(block.range.from, block.range.to)
				: (text.slice(text.lastIndexOf("\n", m.index) + 1).split("\n", 1)[0] ??
					"");
			labels.push({
				key,
				path,
				source: source.replace(m[0], `\\label{${key}}`),
			});
		} else {
			const child = texPath.safeParse(
				posix.normalize(/\.tex$/i.test(key) ? key : `${key}.tex`),
			);
			if (child.success) children.push({ from: m.index, path: child.data });
		}
	}
	return children;
}

/** Static includes share the same path and comment rules as outline navigation. */
export function manuscript(ws: Workspace) {
	const seen = new Set<FilePath>();
	function visit(path: FilePath) {
		if (seen.has(path) || !ws.blocks.has(path)) return;
		seen.add(path);
		for (const child of references(ws.read(path).text, path)) visit(child.path);
	}
	visit(ws.mainFile);
	return seen;
}

/** Interleave headings with static includes in manuscript order, once per source. */
export async function outline(
	ws: Workspace,
	bilingual: BilingualService,
): Promise<Outline> {
	const items: Heading[] = [],
		labels: Outline["labels"] = [];
	const parents: Heading[] = [],
		seen = new Set<FilePath>();
	function add(item: Heading) {
		while ((parents.at(-1)?.level ?? -1) >= item.level) parents.pop();
		item.parentId = parents.at(-1)?.id;
		parents.push(item);
		items.push(item);
	}
	async function visit(path: FilePath) {
		if (seen.has(path) || !ws.blocks.has(path)) return;
		seen.add(path);
		const { text, version } = ws.open(path);
		const { blocks } = await ws.blocks.list(path, version);
		const file = await bilingual.file(path).catch((error: unknown) => {
			// A damaged alignment table should only disable translated titles.
			if (error instanceof LeafError && error.code === "bilingual_io")
				return undefined;
			throw error;
		});
		const local = headings(path, version, text, blocks, file).values();
		let next = local.next().value;
		for (const child of references(text, path, blocks, labels)) {
			while (next && next.range.from < child.from) {
				add(next);
				next = local.next().value;
			}
			await visit(child.path);
		}
		if (next) add(next);
		for (const item of local) add(item);
	}
	await visit(ws.mainFile);
	return { items, labels };
}
