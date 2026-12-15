import { readFileSync } from "node:fs";
import { join } from "node:path";
import { type Pair, segments, skeleton } from "@leaf/bilingual";
import { NativeBlocks, type NativeFileWrite } from "@leaf/native";
import {
	block,
	blockId,
	direction,
	type FilePath,
	LeafError,
	type Params,
	shadowPath,
	structure,
	term,
	texPath,
} from "@leaf/protocol";
import { parse, stringify } from "smol-toml";
import { z } from "zod";
import { type Batch, expected, target } from "../../workspace/batch.ts";
import { diskText } from "../../workspace/document.ts";
import { pathKey, windows } from "../../workspace/paths.ts";
import type { Workspace } from "../../workspace/workspace.ts";
import type { HistoryService } from "../history.ts";
import { manuscript } from "../outline.ts";

export const align = ".leaf/align.json",
	dictionary = ".leaf/glossary.toml";
const side = z.object({ id: blockId, text: z.string(), hash: z.string() });
const row = z.object({
	zh: side,
	en: side,
	pinned: z.boolean(),
	untranslated: z.enum(["zh", "en"]).optional(),
}) satisfies z.ZodType<Pair>;
const group = z.object({
	kind: structure,
	lang: z.enum(["zh", "en"]),
	source: blockId.array(),
	target: blockId.array(),
});
export type Group = z.infer<typeof group>;
const table = z.object({
	groups: z.record(texPath, group.array()).default({}),
	version: z.literal(1),
	direction,
	// Legacy alignment keys en/zh identify the main and shadow slots respectively.
	sourceLanguage: z.enum(["zh", "en"]).optional(),
	files: z.record(texPath, row.array()),
});
export type Table = z.infer<typeof table>;

export function emptyTable(direction: Table["direction"]): Table {
	return { version: 1, direction, files: {}, groups: {} };
}
export function shadow(path: FilePath) {
	return shadowPath.parse(`.leaf/zh/${path}`);
}

function read(root: string, path: string) {
	if (expected(root, path)) return readFileSync(join(root, path), "utf8");
}

export function loadTable(root: string) {
	try {
		const raw = read(root, align);
		if (raw === undefined) return;
		const state = table.parse(JSON.parse(raw));
		if (windows)
			for (const path of Object.keys(state.files)) {
				target(root, path);
				target(root, shadow(texPath.parse(path)));
			}
		return state;
	} catch {
		throw new LeafError("bilingual_io", "无法读取对齐表，请检查文件或回滚");
	}
}

export function saveTable(
	ws: Workspace,
	state: Table,
	origin: "user" | "translator" = "translator",
) {
	ws.apply(origin, { metadata: align, text: JSON.stringify(state) });
}

/** Transfer paired records without changing the arrays used by unaffected views. */
export function remap(
	table: Table,
	writes: Batch["writes"],
	close?: (path: FilePath) => void,
) {
	const added: FilePath[] = [];
	for (const { path, to } of writes) {
		const source = texPath.safeParse(path);
		if (!source.success) continue;
		const from = source.data,
			rows = table.files[from];
		if (!rows) continue;
		close?.(from);
		if (to) {
			table.files[to] = rows;
			table.groups[to] = table.groups[from] ?? [];
			added.push(to);
		}
		delete table.files[from];
		delete table.groups[from];
	}
	return added;
}
function terms(entries: unknown) {
	const items = term.array().parse(entries);
	if (new Set(items.map((t) => t.zh)).size !== items.length)
		throw new LeafError("invalid_glossary", "中文术语重复");
	return items;
}

/** Version the exact TOML on disk, including external edits and rollbacks. */
export class Glossary {
	private version = 0;
	private last: string | undefined;
	private notify: (result: Params<"bilingual.glossary.set">) => void;
	constructor(ws: Workspace, notify: Glossary["notify"]) {
		this.ws = ws;
		this.notify = notify;
	}
	private ws: Workspace;
	get() {
		try {
			const text = read(this.ws.root, dictionary);
			if (this.last !== text) {
				this.last = text;
				this.version++;
			}
			return {
				version: this.version,
				entries: terms(text ? (parse(text).entries ?? []) : []),
			};
		} catch {
			throw new LeafError(
				"invalid_glossary",
				"无法读取术语表，请检查 TOML 和术语",
			);
		}
	}
	async set({ entries, version }: Params<"bilingual.glossary.set">) {
		if (version !== this.get().version)
			throw new LeafError("version_conflict", "术语已变化，请重新读取");
		const text = stringify({ entries: terms(entries) });
		if (this.last === undefined) {
			await this.ws.apply("translator", {
				writes: [write(dictionary, text)],
				revision: this.ws.revision,
				before: null,
			});
		} else this.ws.apply("user", { metadata: dictionary, text });
		const result = this.get();
		this.notify(result);
		return result;
	}
}

export function write(
	path: string,
	text: string,
	stamp?: string,
): NativeFileWrite {
	return {
		path,
		bytes: Buffer.from(text),
		executable: false,
		...(stamp ? { expected: stamp } : {}),
	};
}

function conflict(): never {
	throw new LeafError(
		"init_conflict",
		"已有内容、初始化方向或历史规则冲突，请检查目标文件",
	);
}

async function drafts(
	ws: Workspace,
	items: NonNullable<
		Extract<Params<"bilingual.init">, { direction: "zh-to-en" }>["drafts"]
	>,
) {
	const index = await NativeBlocks.open(ws.root, []);
	const writes: NativeFileWrite[] = [];
	for (const { path, text: input } of items) {
		const text = diskText(input).text;
		const stamp = expected(ws.root, path);
		if (stamp && ws.read(path).text.trim()) conflict();
		await index.update([{ path, text }], []);
		const source = segments(
			block.array().parse(await index.blocks(path)),
			text,
		);
		const en = skeleton(text, source);
		if (!en || !source.some((b) => !b.copy)) conflict();
		writes.push(write(shadow(path), text), write(path, en, stamp));
	}
	return writes;
}

/** Check the whole import before creating a target. No existing draft is replaced. */
export async function createFiles(
	ws: Workspace,
	history: HistoryService,
	input: Exclude<Params<"bilingual.init">, { direction: "auto" }>,
	existing?: Table,
) {
	const paths =
		input.direction === "en-to-zh"
			? [...manuscript(ws)].filter((p) => !existing?.files[p])
			: input.drafts?.map((d) => d.path);
	if (existing && !paths?.length) return [];
	if (!paths?.length || new Set(paths.map(pathKey)).size !== paths.length)
		conflict();
	if (paths.some((p) => expected(ws.root, shadow(p)))) conflict();
	const { state } = await history.status();
	if (state !== "ready")
		throw new LeafError(
			state === "missing" ? "history_disabled" : "history_unavailable",
			"项目历史不可用",
		);
	await history
		.checkPaths([align, dictionary, ...paths, ...paths.map(shadow)])
		.catch(conflict);
	const before = await history.snapshot("idle");
	const revision = ws.revision;
	const writes =
		input.direction === "en-to-zh"
			? paths.map((p) => write(shadow(p), ws.read(p).text))
			: await drafts(ws, input.drafts ?? []);
	if (!expected(ws.root, dictionary))
		writes.push(write(dictionary, "entries = []\n"));
	await ws.apply("translator", { writes, revision, before });
	return paths;
}
