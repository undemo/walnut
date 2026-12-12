import { once } from "node:events";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChangeSet } from "@codemirror/state";
import { block, filePath, update } from "@leaf/protocol";
import { expect, it } from "vitest";
import { z } from "zod";
import { Workspace } from "./workspace.ts";

const path = filePath.parse("chapter.tex");
const quote = "茶🙂水";
async function paragraph(w: Workspace) {
	const text = w.open(path).text;
	const map = await w.blocks.current();
	const item = z
		.array(block)
		.parse(await map.blocks(path))
		.at(-1);
	if (!item) throw Error("Missing quote");
	expect(text.slice(item.range.from, item.range.to)).toBe(`${quote}。`);
	return item;
}
async function cold(root: string) {
	const w = new Workspace(root);
	try {
		return await paragraph(w);
	} finally {
		await w.close();
	}
}
async function external(w: Workspace) {
	const other = filePath.parse("appendix.tex"),
		file = join(w.root, other);
	const added = once(w, "files");
	await writeFile(file, "新附录。");
	await added;
	const index = await w.blocks.current();
	const [saved] = z.array(block).parse(await index.blocks(other));
	if (!saved) throw Error("Missing external block");
	const removed = once(w, "files");
	await rm(file);
	await removed;
	await w.blocks.current();
	expect(w.blocks.has(other)).toBe(false);
	const catalog = JSON.parse(
		await readFile(join(w.root, ".leaf/blocks.json"), "utf8"),
	);
	expect(Object.hasOwn(catalog.files, other)).toBe(false);
}
it("indexes writes, tracks UTF-16 quotes and preserves the saved identity on cold reopen", async () => {
	const root = await mkdtemp(join(tmpdir(), "leaf-blocks-"));
	await writeFile(join(root, "main.tex"), "\\input{chapter}");
	await writeFile(join(root, path), `前文。\n\n${quote}。\n`);
	const w = new Workspace(root);
	try {
		const before = await paragraph(w),
			doc = w.open(path);
		const anchor = {
			path,
			blockId: before.id,
			quote,
			prefix: "",
			suffix: "。",
		};
		const changes = ChangeSet.of(
			{ from: 0, insert: "引言。\n\n" },
			doc.text.length,
		).toJSON();
		w.apply("user", {
			path,
			version: 0,
			updates: [update.parse({ clientID: "writer", changes })],
		});
		expect(await w.resolve(anchor)).toMatchObject({
			status: "resolved",
			version: 1,
			range: {
				from: before.range.from + 5,
				to: before.range.from + 5 + quote.length,
			},
		});
		w.flush();
		await external(w);
		await w.close();
		expect((await cold(root)).id).toBe(before.id);
	} finally {
		await w.close();
		await rm(root, { recursive: true, force: true });
	}
});

it("keeps duplicate paragraph identities between two disjoint changes in one editor transaction", async () => {
	const root = await mkdtemp(join(tmpdir(), "leaf-disjoint-"));
	const main = filePath.parse("main.tex"),
		text = "首。\n\n中间有一段相同的正文。\n\n中间有一段相同的正文。\n\n末。";
	await writeFile(join(root, main), text);
	const w = new Workspace(root);
	try {
		const index = await w.blocks.current();
		const ids = async () =>
			z
				.array(block)
				.parse(await index.blocks(main))
				.map((b) => b.id);
		const before = await ids();
		expect(before).toHaveLength(4);
		const changes = ChangeSet.of(
			[
				{ from: 0, to: 1, insert: "新首" },
				{ from: text.length - 2, to: text.length - 1, insert: "新末" },
			],
			text.length,
		).toJSON();
		w.apply("user", {
			path: main,
			version: 0,
			updates: [update.parse({ clientID: "batch", changes })],
		});
		await w.blocks.current();
		expect(await ids()).toEqual(before);
	} finally {
		await w.close();
		await rm(root, { recursive: true, force: true });
	}
});
