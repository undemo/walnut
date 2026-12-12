import { mkdtemp, rm } from "node:fs/promises";
import {
	type AlignmentEntry,
	type RpcClient as Client,
	type FilePath,
	filePath,
	type HistoryEntry,
} from "@leaf/protocol";
import { expect, test, vi } from "vitest";

// Keep all real-server scenarios in one worker so their TeX processes run sequentially.
import "./bilingual-init.cases.ts";
import "./paired.cases.ts";

const path = filePath.parse("sections/study1.tex");

import { added, initial, preparePaper, translated } from "./fakeTranslation.ts";
import { edit, start } from "./testPaper.ts";

async function state(
	rpc: Client,
	predicate: (entry: AlignmentEntry) => boolean,
) {
	return vi.waitFor(
		async () => {
			const { entries } = await rpc.call("bilingual.status", { path });
			const found = entries.find(predicate);
			if (!found)
				throw Error(
					JSON.stringify(
						entries.map((e) => [e.status, e.activity, e.error, e.structure]),
					),
				);
			return found;
		},
		{ timeout: 5000 },
	);
}
async function init(rpc: Client) {
	const run = await rpc.call("bilingual.init", { direction: "en-to-zh" });
	expect(run.total).toBe(149);
	const status = await vi.waitFor(
		async () => {
			const info = await rpc.call("bilingual.status", { path });
			expect(info.progress?.state).toBe("completed");
			return info;
		},
		{ timeout: 30000, interval: 120 },
	);
	expect(status.progress).toMatchObject({ accepted: 149, failed: 0 });
	if (!status.shadow) throw Error("no shadow");
	expect(status.entries.every((e) => e.status === "synced")).toBe(true);
	return status.shadow.path;
}

async function minimal(rpc: Client, zh: FilePath) {
	const preview = await rpc.call("preview.current", {});
	await edit(rpc, zh, "较弱", "较强");
	const pending = await state(rpc, (e) => e.status === "pending");
	expect((await rpc.call("preview.current", {}))?.revision).toBe(
		preview?.revision,
	);
	await state(rpc, (e) => e.en?.id === pending.en?.id && e.status === "synced");
	expect((await rpc.call("doc.open", { path })).text).toContain(
		"a stronger second return.",
	);
	await vi.waitFor(
		async () =>
			expect((await rpc.call("preview.current", {}))?.revision).toBeGreaterThan(
				preview?.revision ?? 0,
			),
		{ timeout: 6000 },
	);
	const { entries } = await rpc.call("history.list", {});
	expect(entries.every((e) => e.source !== "translator")).toBe(true);
	await edit(rpc, path, "stronger", "brighter");
	const stale = await state(rpc, (e) => e.status === "zh-stale");
	if (!stale.en) throw Error("missing stale block");
	await state(rpc, (e) => e.en?.id === pending.en?.id && e.status === "synced");
	expect((await rpc.call("doc.open", { path: zh })).text).toContain(
		"明亮的第二次回波",
	);
}

async function insertDelete(rpc: Client, zh: FilePath) {
	const text = initial.replace("较弱", "明亮");
	await edit(rpc, zh, text, `${text}\n\n${added}`);
	await vi.waitFor(
		async () =>
			expect((await rpc.call("doc.open", { path })).text).toContain(translated),
		{ timeout: 5000 },
	);
	await edit(rpc, zh, `\n\n${added}`, "");
	const removal = await state(
		rpc,
		(e) => e.structure === "delete" && e.activity === "review",
	);
	const p = removal.proposal?.patch;
	if (!p) throw Error("no proposal");
	expect(p.before).toBe(translated);
	expect(p.after).toBe("");
	expect((await rpc.call("patch.accept", { id: p.id })).outcome).toBe(
		"accepted",
	);
	expect((await rpc.call("doc.open", { path })).text).not.toContain(translated);
}

async function conflicts(rpc: Client, zh: FilePath) {
	await edit(rpc, path, "brighter", "weaker");
	await state(rpc, (e) => e.status === "zh-stale");
	await edit(rpc, zh, "明亮", "昏暗");
	const conflict = await state(
		rpc,
		(e) => e.status === "conflict" && e.activity === "review",
	);
	if (!conflict.en || !conflict.proposal || !conflict.zh)
		throw Error("missing conflict");
	expect((await rpc.call("doc.open", { path })).text).toContain("weaker");
	await rpc.call("patch.reject", { id: conflict.proposal.patch.id });
	await rpc.call("bilingual.retranslate", { zhBlockId: conflict.zh.id });
	const retry = await state(
		rpc,
		(e) => e.status === "conflict" && e.activity === "review",
	);
	if (!retry.proposal) throw Error("missing proposal");
	expect(
		(await rpc.call("patch.accept", { id: retry.proposal.patch.id })).outcome,
	).toBe("accepted");
	await rpc.call("bilingual.pin", { enBlockId: conflict.en.id, pinned: true });
	await edit(rpc, zh, "昏暗", "明亮");
	const locked = await state(rpc, (e) => e.pinned && e.activity === "review");
	expect(locked.proposal?.patch.origin).toBe("translator");
}

async function restore(rpc: Client, zh: FilePath, id: HistoryEntry["id"]) {
	const glossary = await rpc.call("bilingual.glossary.get", {});
	const saved = await rpc.call("bilingual.glossary.set", {
		entries: [{ zh: "参考脉冲", en: "reference pulse" }],
		version: glossary.version,
	});
	expect(saved.entries[0]?.en).toBe("reference pulse");
	await expect(
		rpc.call("bilingual.glossary.set", glossary),
	).rejects.toMatchObject({ code: "version_conflict" });
	const { currentTree } = await rpc.call("history.diff", {
		from: id,
		to: "current",
	});
	if (!currentTree) throw Error("no tree");
	await rpc.call("history.restore", {
		scope: "project",
		entry: id,
		currentTree,
	});
	expect((await rpc.call("doc.open", { path: zh })).text).toContain(initial);
	expect((await rpc.call("bilingual.glossary.get", {})).entries).toEqual([]);
	expect(
		(await rpc.call("bilingual.status", { path })).entries.filter(
			(e) => e.status !== "synced",
		),
	).toEqual([]);
}
async function splitMerge(rpc: Client, zh: FilePath) {
	const phrase = "回波。我们",
		sep = "回波。\n\n我们";
	for (const kind of ["split", "merge"]) {
		if (kind === "split") await edit(rpc, zh, phrase, sep);
		else await edit(rpc, zh, sep, phrase);
		const proposal = (
			await state(rpc, (e) => e.structure === kind && e.activity === "review")
		).proposal;
		if (!proposal) throw Error("missing structural patch");
		expect(
			(await rpc.call("patch.accept", { id: proposal.patch.id })).outcome,
		).toBe("accepted");
		expect(
			(await rpc.call("bilingual.status", { path })).entries.filter(
				(e) => e.status !== "synced",
			),
		).toEqual([]);
	}
}

async function reverseStructure(rpc: Client, zh: FilePath) {
	const text = "Two recorders face opposite walls.";
	const insertion = "A separate acoustic measurement.\n\n";
	await edit(rpc, path, text, insertion + text);
	const added = await state(rpc, (e) => !e.zh && e.status === "zh-stale");
	if (!added.en) throw Error("missing addition");
	const old = (await rpc.call("doc.open", { path: zh })).text;
	await state(rpc, (e) => e.en?.id === added.en?.id && e.status === "synced");
	expect((await rpc.call("doc.open", { path: zh })).text).not.toEqual(old);
	await edit(rpc, path, insertion, "");
	const deleted = await state(rpc, (e) => !e.en && e.status === "zh-stale");
	if (!deleted.zh) throw Error("missing deletion");
	const review = await state(
		rpc,
		(e) => e.structure === "delete" && e.activity === "review",
	);
	if (!review.proposal) throw Error("missing review");
	await rpc.call("patch.reject", { id: review.proposal.patch.id });
	await state(rpc, (e) => !e.en && e.mode === "unpaired");
}

test("real service translates en-ieee, reviews, restores both documents and alignment", async () => {
	const root = await mkdtemp("/tmp/p6-rpc-");
	await preparePaper(root);
	const { rpc, server } = await start(root);
	try {
		const zh = await init(rpc);
		const milestone = await rpc.call("history.createMilestone", {
			name: "初译",
		});
		await minimal(rpc, zh);
		await insertDelete(rpc, zh);
		await conflicts(rpc, zh);
		await restore(rpc, zh, milestone.id);
		await splitMerge(rpc, zh);
		await reverseStructure(rpc, zh);
	} finally {
		rpc.socket.close();
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
}, 60000);
