import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { NativeHistory } from "@leaf/native";
import {
	filePath,
	type HistoryEntry,
	LeafError,
	type Payload,
} from "@leaf/protocol";
import { afterEach, expect, it, vi } from "vitest";
import { Workspace } from "../workspace/workspace.ts";
import { HistoryService } from "./history.ts";

const path = filePath.parse("main.tex");
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const close of cleanup.splice(0)) await close();
});

async function project(delay?: number) {
	const root = mkdtempSync(join(tmpdir(), "leaf-history-"));
	writeFileSync(join(root, path), "文🙂章\n\n第二个段落");
	const ws = new Workspace(root);
	void ws.blocks;
	const notices: Payload<"history.changed">[] = [];
	const service = new HistoryService(ws, (e) => notices.push(e), delay);
	cleanup.push(async () => {
		await service.close();
		await ws.close();
		rmSync(root, { recursive: true, force: true });
	});
	expect((await service.status()).state).toBe("missing");
	await expect(service.list({})).rejects.toMatchObject({
		code: "history_disabled",
	});
	await service.init();
	function insert(s: string) {
		const { text, version } = ws.open(path);
		expect(
			ws.apply("user", {
				path,
				version,
				updates: [{ clientID: "test", changes: [[0, s], text.length] }],
			}).accepted,
		).toBe(true);
	}
	return {
		ws,
		service,
		notices,
		insert,
		events: () => notices.flatMap((n) => ("entry" in n ? [n.entry] : [])),
	};
}

it("resets the idle timer and reuses the last tree", async () => {
	const { service, insert, events, ws } = await project(60);
	insert("1");
	await pause(35);
	insert("2");
	ws.save(path);
	expect(readFileSync(join(ws.root, path), "utf8")).toMatch(/^21文/);
	await pause(35);
	expect(events()).toHaveLength(0);
	await vi.waitFor(() => expect(events()).toHaveLength(1));
	expect(events()[0]).toMatchObject({ source: "idle" });
	await service.snapshot("agent");
	expect(events()).toHaveLength(1);
});

it("freezes unsaved sources before accepting more edits", async () => {
	const { service, insert, ws, events } = await project();
	insert("A");
	const original = ws.historyInput.bind(ws);
	vi.spyOn(ws, "historyInput").mockImplementationOnce(() => {
		const state = original();
		insert("B");
		return state;
	});
	const first = await service.snapshot("agent");
	expect(readFileSync(join(ws.root, path), "utf8")).toMatch(/^文/);
	const second = await service.snapshot("idle");
	expect(events().map((e) => e.source)).toEqual(["agent", "idle"]);
	const diff = await service.diff({ from: first, to: second, path });
	expect(diff.files[0]?.blocks[0]).toMatchObject({
		before: { text: "A文🙂章", block: { range: { from: 0, to: 5 } } },
		after: { text: "BA文🙂章" },
	});
});

it("refuses a stale confirmation and a missing block", async () => {
	const { service, insert, ws } = await project();
	const entry = await service.snapshot("agent");
	insert("a");
	const compare = async () =>
		service.diff({ from: entry, to: "current", path });
	const first = await compare();
	const scope = first.files[0]?.blocks[0]?.restore;
	if (!first.currentTree || !scope) throw Error("缺少块");
	insert("b");
	await expect(
		service.restore({ entry, currentTree: first.currentTree, scope }),
	).rejects.toMatchObject({ code: "version_conflict" });
	const state = ws.open(path);
	ws.apply("user", {
		path,
		version: state.version,
		updates: [{ clientID: "del", changes: [[8], state.text.length - 8] }],
	});
	const last = await compare();
	if (!last.currentTree) throw Error("缺少版本");
	await expect(
		service.restore({ entry, currentTree: last.currentTree, scope }),
	).rejects.toMatchObject({ code: "anchor_lost" });
	expect(ws.open(path).text).toBe("第二个段落");
});

it("restores using the pre-edit ID and leaves another paragraph alone", async () => {
	const { service, insert, ws, events } = await project();
	const entry = await service.createMilestone({ name: "初稿" });
	insert("新");
	const diff = await service.diff({ from: entry.id, to: "current", path });
	const scope = diff.files[0]?.blocks[0]?.restore;
	if (!scope || !diff.currentTree) throw Error("无恢复范围");
	const result = await service.restore({
		entry: entry.id,
		currentTree: diff.currentTree,
		scope,
	});
	expect(ws.open(path).text).toBe("文🙂章\n\n第二个段落");
	expect(events().map((e) => e.source)).toEqual(["user"]);
	if (!result.undo) throw Error("没有撤销");
	expect((await service.restore({ undo: result.undo })).undo).toBeNull();
	expect(ws.open(path).text).toBe("新文🙂章\n\n第二个段落");
	await expect(service.restore({ undo: result.undo })).rejects.toMatchObject({
		code: "history_undo_expired",
	});
});

it("reports the published prefix and can recover it from the before snapshot", async () => {
	const { service, ws, insert } = await project();
	const entry = await service.snapshot("idle");
	insert("用户");
	const params = async (id: HistoryEntry["id"]) => {
		const { currentTree } = await service.diff({ from: id, to: "current" });
		if (!currentTree) throw Error("无当前树");
		return { currentTree, entry: id, scope: "project" as const };
	};
	const original = NativeHistory.prototype.plan;
	const mock = vi
		.spyOn(NativeHistory.prototype, "plan")
		.mockImplementationOnce(async function (
			this: InstanceType<typeof NativeHistory>,
			...args
		) {
			const plan = await original.apply(this, args);
			plan.writes.push({ path: "missing.txt", executable: false });
			return plan;
		});
	try {
		const result = await service
			.restore(await params(entry))
			.catch((error: unknown) => error);
		expect(result).toMatchObject({
			code: "history_incomplete",
			recovery: { written: [path] },
		});
		expect(ws.open(path).text).toMatch(/^文/);
		if (!(result instanceof LeafError) || !result.recovery?.before)
			throw Error("缺少恢复点");
		await service.restore(await params(result.recovery.before));
		expect(ws.open(path).text).toMatch(/^用户/);
	} finally {
		mock.mockRestore();
	}
});

it("invalidates undo across edits in another document, milestones, and new restores", async () => {
	const { service, ws, insert } = await project();
	const other = filePath.parse("other.tex");
	writeFileSync(join(ws.root, other), "x");
	const entry = await service.createMilestone({ name: "初稿" });
	const rollback = async () => {
		insert("甲");
		const { currentTree } = await service.diff({
			from: entry.id,
			to: "current",
		});
		if (!currentTree) throw Error("无当前树");
		const { undo } = await service.restore({
			entry: entry.id,
			scope: { path },
			currentTree,
		});
		if (!undo) throw Error("缺少撤销");
		return { undo };
	};
	const expired = { code: "history_undo_expired" };
	const one = await rollback();
	ws.apply("user", {
		path: other,
		version: 0,
		updates: [{ clientID: "x", changes: [[0, "Y"], 1] }],
	});
	await expect(service.restore(one)).rejects.toMatchObject(expired);
	expect(ws.open(other).text).toBe("Yx");
	const two = await rollback();
	await service.createMilestone({ name: "二稿" });
	await expect(service.restore(two)).rejects.toMatchObject(expired);
	const three = await rollback();
	const four = await rollback();
	await expect(service.restore(three)).rejects.toMatchObject(expired);
	await service.restore(four);
	expect(ws.open(path).text).toMatch(/^甲/);
	expect(ws.open(other).text).toBe("Yx");
});

it("keeps the recovery point private and schedules a normal idle version", async () => {
	const { service, insert, events } = await project(100);
	const first = await service.createMilestone({ name: "初稿" });
	insert("A");
	const { currentTree } = await service.diff({ from: first.id, to: "current" });
	if (!currentTree) throw Error("无当前树");
	const { undo } = await service.restore({
		entry: first.id,
		currentTree,
		scope: "project",
	});
	if (!undo) throw Error("没有撤销");
	expect((await service.list({})).entries).toEqual([first]);
	await vi.waitFor(() =>
		expect(events().map((e) => e.source)).toEqual(["user", "idle"]),
	);
	await service.restore({ undo });
	expect(events().map((e) => e.source)).toEqual(["user", "idle"]);
});

it("undo restores a removed new paragraph without disturbing its neighbours", async () => {
	const { service, insert, ws } = await project();
	const entry = await service.createMilestone({ name: "initial" });
	insert("新增段落\n\n");
	const original = ws.open(path).text;
	const { currentTree, files } = await service.diff({
		from: entry.id,
		to: "current",
		path,
	});
	const scope = files[0]?.blocks.find((b) => b.change === "added")?.restore;
	if (!scope || !currentTree) throw Error("missing added paragraph");
	const { undo } = await service.restore({
		entry: entry.id,
		scope,
		currentTree,
	});
	expect(ws.open(path).text).not.toContain("新增段落");
	if (!undo) throw Error("missing undo");
	await service.restore({ undo });
	expect(ws.open(path).text).toBe(original);
});

it("only accepts the latest restore even without intervening edits", async () => {
	const { service, ws, insert } = await project();
	const first = await service.createMilestone({ name: "first" });
	insert("新");
	const second = await service.createMilestone({ name: "second" });
	const apply = async (entry: HistoryEntry) => {
		const { currentTree } = await service.diff({
			from: entry.id,
			to: "current",
		});
		if (!currentTree) throw Error("missing tree");
		const { undo } = await service.restore({
			entry: entry.id,
			scope: "project",
			currentTree,
		});
		if (!undo) throw Error("missing undo");
		return { undo };
	};
	const previous = await apply(first);
	const latest = await apply(second);
	await expect(service.restore(previous)).rejects.toMatchObject({
		code: "history_undo_expired",
	});
	expect(ws.open(path).text).toMatch(/^新/);
	await service.restore(latest);
	expect(ws.open(path).text).toMatch(/^文/);
});
