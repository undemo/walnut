import { readdir, rm } from "node:fs/promises";
import { text } from "node:stream/consumers";
import { filePath } from "@leaf/protocol";
import { expect, it, vi } from "vitest";
import { fromBufferPromise } from "yauzl";
import { project, start, stop } from "./testPaper.ts";

async function documentXml(file: Blob) {
	expect(file.type).toBe(
		"application/vnd.openxmlformats-officedocument.wordprocessingml.document",
	);
	const zip = await fromBufferPromise(Buffer.from(await file.arrayBuffer()));
	try {
		for await (const entry of zip.eachEntry())
			if (entry.fileName === "word/document.xml")
				return await text(await zip.openReadStreamPromise(entry));
		throw Error("Missing document.xml");
	} finally {
		zip.close();
	}
}

it("exports each manuscript directly from source without a preview revision", async () => {
	const root = await project();
	const s = await start(root);
	try {
		const { rpc } = s;
		expect((await fetch(new URL("/docx", s.server.url))).status).toBe(403);
		expect(await documentXml(await rpc.docx())).toContain("Test");
		await rpc.call("bilingual.init", { direction: "en-to-zh" });
		await vi.waitFor(
			async () => {
				const state = await rpc.call("bilingual.status", {
					path: filePath.parse("main.tex"),
				});
				expect(state.progress?.accepted).toBe(1);
			},
			{ timeout: 5000 },
		);
		await rpc.call("preview.select", { translated: true });
		rpc.translated = true;
		const translated = await documentXml(await rpc.docx());
		expect(translated).toContain("声");
		expect(translated).not.toContain(">Test<");
		expect((await readdir(root)).some((file) => file.endsWith(".docx"))).toBe(
			false,
		);
	} finally {
		await stop(s);
		await rm(root, { force: true, recursive: true });
	}
}, 15000);
