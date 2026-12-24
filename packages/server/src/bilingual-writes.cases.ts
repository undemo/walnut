import { readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { filePath, type RpcClient } from "@leaf/protocol";
import { expect, test, vi } from "vitest";
import { edit, project, restore, start, stop } from "./testPaper.ts";

const path = filePath.parse("main.tex");
type Service = Awaited<ReturnType<typeof start>>;
export async function open(rpc: RpcClient) {
	await rpc.call("bilingual.init", { direction: "en-to-zh" });
	const info = await vi.waitFor(
		async () => {
			const status = await rpc.call("bilingual.status", { path });
			expect(status.progress?.accepted).toBe(1);
			return status;
		},
		{ timeout: 5000 },
	);
	if (!info.shadow) throw Error("missing shadow");
	return info.shadow.path;
}

async function agent({ rpc, fake }: Service) {
	fake.setResponses([
		fauxAssistantMessage(
			fauxToolCall("propose_edit", {
				selection: 1,
				after: "Example",
				zh: "示例",
			}),
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage("审阅"),
	]);
	const [model] = (await rpc.call("agent.listModels", {})).models;
	if (!model) throw Error("missing model");
	const { session } = await rpc.call("agent.createSession", {
		model,
		thinking: "off",
	});
	const { text, version } = await rpc.call("doc.open", { path });
	const from = text.indexOf("Test");
	const { anchors } = await rpc.call("agent.selection", {
		path,
		version,
		range: { from, to: from + 4 },
	});
	const sessionId = session.id;
	await rpc.call("agent.prompt", { sessionId, anchors, text: "改词" });
	const item = await vi.waitFor(
		async () => {
			const [item] = (await rpc.call("patch.list", { sessionId })).items;
			if (!item) throw Error("waiting for proposal");
			return item;
		},
		{ timeout: 5000 },
	);
	expect((await rpc.call("patch.accept", { id: item.patch.id })).outcome).toBe(
		"accepted",
	);
}

test("paired Agent edits sync both texts and external edits do not translate", async () => {
	const root = await project(),
		s = await start(root);
	try {
		const zh = await open(s.rpc);
		await expect(
			s.rpc.call("agent.selection", {
				path: zh,
				version: 1,
				range: { from: 0, to: 2 },
			}),
		).rejects.toMatchObject({ code: "selection_copy" });
		await agent(s);
		const state = async () =>
			(await s.rpc.call("bilingual.status", { path })).entries.find(
				(e) => e.mode === "translate",
			);
		await vi.waitFor(async () =>
			expect((await state())?.status).toBe("synced"),
		);
		const file = join(root, zh);
		await writeFile(
			file,
			(await readFile(file, "utf8")).replace("示例", "变化"),
		);
		await vi.waitFor(
			async () =>
				expect(await state()).toMatchObject({
					status: "pending",
					activity: "idle",
				}),
			{ timeout: 4000 },
		);
		expect((await s.rpc.call("doc.open", { path })).text).toContain("Example");
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 15000);

test("a late translation cannot overwrite an intervening English change", async () => {
	const root = await project(),
		s = await start(root);
	try {
		const zh = await open(s.rpc);
		const started = Promise.withResolvers<void>(),
			release = Promise.withResolvers<void>();
		s.fake.setResponses([
			async () => {
				started.resolve();
				await release.promise;
				return fauxAssistantMessage('["Stale"]');
			},
			fauxAssistantMessage('["New"]'),
		]);
		await edit(s.rpc, zh, "声", "新");
		await started.promise;
		await edit(s.rpc, path, "Test", "Manual");
		release.resolve();
		await vi.waitFor(
			async () => {
				const { entries } = await s.rpc.call("bilingual.status", { path });
				expect(
					entries.find((e) => e.activity === "review")?.proposal?.patch.after,
				).toBe("New");
			},
			{ timeout: 5000 },
		);
		expect((await s.rpc.call("doc.open", { path })).text).toContain("Manual");
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 15000);

async function idleSnapshot(rpc: RpcClient) {
	return vi.waitFor(
		async () => {
			const { entries } = await rpc.call("history.list", {});
			const first = entries[0];
			if (!first || first.source !== "idle") throw Error("waiting for idle");
			const diff = await rpc.call("history.diff", {
				from: first.id,
				to: "current",
			});
			if (diff.files.length) throw Error("waiting for idle");
			return first.id;
		},
		{ timeout: 4000 },
	);
}

test("P4 idle snapshot after auto acceptance restores both texts and exact alignment", async () => {
	const root = await project(),
		s = await start(root, true, 150);
	const { rpc, fake } = s;
	try {
		const zh = await open(rpc);
		fake.setResponses([fauxAssistantMessage('["Sound"]')]);
		await edit(rpc, zh, "声", "声音");
		await vi.waitFor(
			async () =>
				expect((await rpc.call("doc.open", { path })).text).toContain("Sound"),
			{ timeout: 4000 },
		);
		const entry = await idleSnapshot(rpc);
		await edit(rpc, path, "Sound", "Alternate");
		const { currentTree } = await rpc.call("history.diff", {
			from: entry,
			to: "current",
		});
		if (!currentTree) throw Error("no tree");
		await rpc.call("history.restore", { entry, currentTree, scope: "project" });
		expect((await rpc.call("doc.open", { path })).text).toContain("Sound");
		expect((await rpc.call("doc.open", { path: zh })).text).toContain("声音");
		expect(
			(await rpc.call("bilingual.status", { path })).entries.every(
				(e) => e.status === "synced",
			),
		).toBe(true);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 15000);

test("file rollback and undo include its translation and preserve other files", async () => {
	const root = await project();
	const other = filePath.parse("part.tex");
	await writeFile(join(root, other), "Example chapter.\n");
	await writeFile(
		join(root, path),
		"\\documentclass{article}\n\\begin{document}\nTest\n\n\\input{part}\n\\end{document}\n",
	);
	const s = await start(root);
	const { rpc } = s;
	const status = (p = path) => rpc.call("bilingual.status", { path: p });
	try {
		const early = await rpc.call("history.createMilestone", { name: "before" });
		await rpc.call("bilingual.init", { direction: "en-to-zh" });
		await vi.waitFor(async () =>
			expect((await status()).progress?.state).toBe("completed"),
		);
		const original = await status();
		if (!original.shadow) throw Error("missing translation");
		const shadow = original.shadow.path;
		const read = async () =>
			(await rpc.call("doc.open", { path: shadow })).text;
		const first = await read();
		const entry = await rpc.call("history.createMilestone", { name: "paired" });
		await agent(s);
		const second = await read();
		expect(second).toContain("示例");
		const block = (await status(other)).entries.find(
			(e) => e.mode === "translate",
		)?.en;
		if (!block) throw Error("missing other file");
		await rpc.call("bilingual.pin", { enBlockId: block.id, pinned: true });
		const { undo } = await restore(rpc, entry.id, { path });
		expect(await read()).toBe(first);
		expect((await status()).entries).toEqual(original.entries);
		expect((await status(other)).entries.some((e) => e.pinned)).toBe(true);
		if (!undo) throw Error("no undo");
		await rpc.call("history.restore", { undo });
		expect(await read()).toBe(second);
		expect((await status()).entries.every((e) => e.status === "synced")).toBe(
			true,
		);
		const previous = await restore(rpc, early.id, { path });
		expect((await status()).shadow).toBeUndefined();
		expect((await status(other)).entries.some((e) => e.pinned)).toBe(true);
		if (!previous.undo) throw Error("no undo");
		await rpc.call("history.restore", { undo: previous.undo });
		expect(await read()).toBe(second);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 15000);

test.each([
	"both",
	"en",
	"zh",
] as const)("resolve a two-sided edit using %s", async (choice) => {
	const root = await project();
	const s = await start(root);
	const { rpc } = s;
	try {
		const zh = await open(rpc);
		await edit(rpc, path, "Test", "Manual");
		await edit(rpc, zh, "声", "手改");
		const status = () => rpc.call("bilingual.status", { path });
		const data = await vi.waitFor(async () => {
			const data = await status();
			expect(data.entries.some((e) => e.changes)).toBe(true);
			return data;
		});
		const row = data.entries.find((e) => e.changes);
		if (!row?.en || !data.shadow) throw Error("missing conflict details");
		expect(row.changes?.en).toMatchObject({ before: "Test", after: "Manual" });
		const input = {
			choice,
			id: row.en.id,
			enVersion: data.enVersion,
			zhVersion: data.shadow.version,
		};
		await expect(
			rpc.call("bilingual.resolve", {
				...input,
				enVersion: data.enVersion + 1,
			}),
		).rejects.toMatchObject({ code: "version_conflict" });
		s.fake.setResponses([
			fauxAssistantMessage(choice === "zh" ? '["Revised"]' : '["重译"]'),
		]);
		await rpc.call("bilingual.resolve", input);
		await vi.waitFor(
			async () =>
				expect(
					(await status()).entries.every((e) => e.status === "synced"),
				).toBe(true),
			{ timeout: 4000 },
		);
		expect((await rpc.call("doc.open", { path })).text).toContain(
			choice === "zh" ? "Revised" : "Manual",
		);
		expect((await rpc.call("doc.open", { path: zh })).text).toContain(
			choice === "en" ? "重译" : "手改",
		);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 10000);

test("rebuild only structurally mismatched translation after taking a recovery snapshot", async () => {
	const root = await project();
	let s = await start(root);
	try {
		const zh = await open(s.rpc);
		await stop(s);
		const file = join(root, zh);
		const extra = (await readFile(file, "utf8")).replace(
			"声",
			"声\n\n额外的段落。",
		);
		await writeFile(file, extra);
		s = await start(root);
		const { rpc } = s;
		const status = () => rpc.call("bilingual.status", { path });
		const data = await status();
		const row = data.entries.find((e) => e.status === "conflict" && !e.changes);
		if (!row?.zh || !data.shadow) throw Error("missing unmatched paragraph");
		await rpc.call("bilingual.resolve", {
			id: row.zh.id,
			choice: "rebuild",
			enVersion: data.enVersion,
			zhVersion: data.shadow.version,
		});
		await vi.waitFor(
			async () => expect((await status()).progress?.accepted).toBe(1),
			{ timeout: 4000 },
		);
		expect((await status()).entries.every((e) => e.status === "synced")).toBe(
			true,
		);
		const [backup] = (await rpc.call("history.list", { path })).entries;
		if (!backup) throw Error("missing recovery snapshot");
		await restore(rpc, backup.id, { path });
		expect((await rpc.call("doc.open", { path: zh })).text).toBe(extra);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 10000);

test("typing across a split and reopening preserves a group but never revives its proposal", async () => {
	const root = await project();
	let s = await start(root);
	try {
		s.fake.setResponses([
			fauxAssistantMessage('["声响回波"]'),
			fauxAssistantMessage('["Sound","Echo"]'),
		]);
		const zh = await open(s.rpc);
		await edit(s.rpc, zh, "声响回波", "声响\n\n回波");
		const splits = async () =>
			(await s.rpc.call("bilingual.status", { path })).entries.filter(
				(e) => e.structure === "split",
			);
		await vi.waitFor(async () => expect(await splits()).toHaveLength(2));
		await edit(s.rpc, zh, "响", "音");
		const waitReview = () =>
			vi.waitFor(
				async () => expect((await splits())[0]?.activity).toBe("review"),
				{ timeout: 3000 },
			);
		await waitReview();
		const old = (await splits())[0]?.proposal?.patch;
		expect(old?.before).toBe("Test");
		expect(old?.after).toBe("Sound\n\nEcho");
		await stop(s);
		s = await start(root);
		const [row] = await splits();
		expect(row?.activity).toBe("idle");
		expect(row?.proposal).toBeUndefined();
		if (!row?.zh) throw Error("missing saved relation");
		await s.rpc.call("bilingual.retranslate", { zhBlockId: row.zh.id });
		await waitReview();
		expect((await splits())[0]?.proposal?.patch.id).not.toBe(old?.id);
		expect((await s.rpc.call("doc.open", { path })).text).toContain("Test");
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 15000);
