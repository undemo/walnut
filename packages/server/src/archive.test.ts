import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import { LibraryClient } from "@leaf/protocol";
import { expect, it } from "vitest";
import { serve } from "./index.ts";
import { articleZip } from "./testPaper.ts";

const article = String.raw`\documentclass{article}
\begin{document}Journal sample.\end{document}`;
async function fixture() {
	const root = await mkdtemp("/tmp/import-");
	const data = await articleZip(root, article);
	const server = await serve(
		root,
		0,
		"127.0.0.1",
		undefined,
		undefined,
		createModels(),
	);
	const client = new LibraryClient(server.url);
	return {
		root,
		client,
		data,
		async close() {
			await server.close();
			await rm(root, { recursive: true, force: true });
		},
	};
}
it("strips wrappers, preserves the source and never overwrites existing projects", async () => {
	const { root, client, data, close } = await fixture();
	try {
		const file = new Blob([new Uint8Array(data)]);
		await expect(
			client.importZip("sample", file, "../../other.tex"),
		).rejects.toThrow("候选");
		const results = await Promise.allSettled(
			[1, 2].map(() => client.importZip("sample", file, "")),
		);
		expect(results.filter((r) => r.status === "fulfilled")).toMatchObject([
			{ value: { name: "sample", template: "zip" } },
		]);
		await expect(client.importZip("sample", file, "")).rejects.toThrow(
			"已存在",
		);
		expect(await readFile(join(root, "sample/main.tex"), "utf8")).toBe(article);
	} finally {
		await close();
	}
});
it("rejects traversal, links, encryption, invalid checksums, entry count and expansion limits without publishing", async () => {
	const { root, client, data, close } = await fixture();
	try {
		const central = data.lastIndexOf(Buffer.from([80, 75, 1, 2]));
		const end = data.lastIndexOf(Buffer.from([80, 75, 5, 6]));
		const tests = [
			(b: Buffer) => b.write("../x/paper.tex", central + 46),
			(b: Buffer) => b.write(".git/", central + 46),
			(b: Buffer) => b.writeUInt32LE(0xa1ff0000, central + 38),
			(b: Buffer) => b.writeUInt16LE(1, central + 8),
			(b: Buffer) => b.writeUInt32LE(0, central + 16),
			(b: Buffer) => b.writeUInt16LE(2001, end + 10),
			(b: Buffer) => b.writeUInt32LE(51 * 1024 * 1024, central + 24),
			(b: Buffer) => b.writeUInt32LE(1, central + 24),
		];
		for (const mutate of tests) {
			const b = Buffer.from(data);
			mutate(b);
			await expect(
				client.importZip("invalid", new Blob([b]), ""),
			).rejects.toThrow();
			expect((await readdir(root)).sort()).toEqual([".src", ".walnut"]);
		}
	} finally {
		await close();
	}
});
