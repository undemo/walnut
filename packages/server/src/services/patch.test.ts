import { execFileSync } from "node:child_process";
import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChangeSet } from "@codemirror/state";
import { createModels, fauxProvider } from "@earendil-works/pi-ai";
import { AgentSession } from "@leaf/agent";
import {
	blockId,
	filePath,
	historyPath,
	type PatchView,
	update,
} from "@leaf/protocol";
import { afterEach, expect, test, vi } from "vitest";
import { Workspace } from "../workspace/workspace.ts";
import {
	attachments,
	locateBlock,
	selection,
	sourceBlocks,
} from "./agentSource.ts";
import { HistoryService } from "./history.ts";
import { PatchService } from "./patch.ts";

const path = filePath.parse("main.tex");
const original = "第一段用语繁复，需改写。\n\n第二段说明结果。\n";
const cleanup: Array<() => Promise<void>> = [];
afterEach(async () => {
	for (const close of cleanup.splice(0)) await close();
});

function proposer(
	ws: Workspace,
	patches: PatchService,
	sessionId: AgentSession["session"]["id"],
) {
	return async function propose(
		before: string,
		after: string,
		owner = sessionId,
	) {
		const { text, version } = ws.open(path);
		const from = text.indexOf(before);
		const { anchors } = await selection(ws, {
			path,
			version,
			range: { from, to: from + before.length },
		});
		const [target] = await attachments(ws, anchors);
		if (!target) throw new Error("missing attachment");
		return patches.propose(owner)(target, { after });
	};
}
async function setup() {
	const root = await mkdtemp(join(tmpdir(), "leaf-review-"));
	execFileSync("git", ["init", "-q", root]);
	await writeFile(join(root, path), original);
	const ws = new Workspace(root);
	const history = new HistoryService(ws, () => {});
	const models = createModels();
	const fake = fauxProvider();
	models.setProvider(fake.provider);
	const { provider, id } = fake.getModel();
	const runtime = { models, publish: () => {} };
	const session = await AgentSession.create(root, { provider, id }, runtime);
	const sessionId = session.session.id;
	const sessions = new Map([[sessionId, session]]);
	const seen: PatchView[] = [];
	const patches = new PatchService(ws, sessions, history, (p) => seen.push(p));
	cleanup.push(async () => {
		await patches.close();
		await history.close();
		await ws.close();
		await rm(root, { recursive: true, force: true });
	});
	const propose = proposer(ws, patches, sessionId);
	return {
		ws,
		root,
		patches,
		history,
		propose,
		sessions,
		seen,
		sessionId,
		runtime,
		session,
	};
}

function change(ws: Workspace, before: string, insert: string) {
	const { text, version } = ws.open(path);
	const from = text.indexOf(before);
	const changes = ChangeSet.of(
		{ from, to: from + before.length, insert },
		text.length,
	);
	ws.apply("user", {
		path,
		version,
		updates: [update.parse({ clientID: "writer", changes: changes.toJSON() })],
	});
}

test("refreshing the review panel while accepting reads the committed status", async () => {
	const { sessionId, propose, patches } = await setup();
	const id = await propose("结果", "结论");
	const [review, list] = await Promise.all([
		patches.accept(id),
		patches.list({ sessionId }),
	]);
	expect(review.outcome).toBe("accepted");
	expect(list.items[0]?.patch.status).toBe("accepted");
});
test("accept once at the shifted location and reject without writing", async () => {
	const { ws, patches, propose, history, sessionId, root, runtime } =
		await setup();
	const spy = vi.spyOn(history, "snapshot");
	const a = await propose("繁复", "冗长");
	const b = await propose("结果", "结论");
	change(ws, "第一段", "第一段🙂");
	const { items } = await patches.list({ sessionId });
	expect(items[0]?.location?.range.from).toBe(original.indexOf("繁复") + 2);
	const [result, repeat] = await Promise.allSettled([
		patches.accept(a),
		patches.accept(a),
	]);
	expect(result).toMatchObject({
		status: "fulfilled",
		value: { outcome: "accepted" },
	});
	expect(repeat).toMatchObject({
		status: "rejected",
		reason: { code: "patch_closed" },
	});
	await patches.reject(b);
	expect(ws.read(path).text).toBe(
		original.replace("第一段", "第一段🙂").replace("繁复", "冗长"),
	);
	expect(spy).toHaveBeenCalledExactlyOnceWith("agent");
	const [loaded] = await AgentSession.load(root, runtime);
	expect(loaded?.patches.get(a)?.status).toBe("accepted");
	expect(loaded?.patches.get(b)?.status).toBe("rejected");
});

test("batch follows creation order, skipping lost text and preserving edits", async () => {
	const { ws, patches, propose, sessionId } = await setup();
	const first = await propose("用语繁复", "冗长");
	const last = await propose("结果", "结论");
	change(ws, "用语繁复", "手工修改");
	const { results } = await patches.acceptAll({
		sessionId,
		ids: [last, first],
	});
	expect(results.map((r) => r.outcome)).toEqual(["conflicted", "accepted"]);
	expect(results[0]?.item.patch.id).toBe(first);
	expect(ws.read(path).text).toContain("手工修改");
	expect(ws.read(path).text).toContain("结论");
});

test("overlap conflicts even if the replacement still contains the old quote", async () => {
	const { patches, propose, sessionId, ws, seen } = await setup();
	const a = await propose("繁复", "繁复且抽象");
	const b = await propose("繁复", "晦涩");
	const c = await propose("需改写", "待调整");
	const { results } = await patches.acceptAll({ sessionId, ids: [c, b, a] });
	expect(results.map((r) => r.outcome)).toEqual([
		"accepted",
		"conflicted",
		"accepted",
	]);
	expect(results[1]?.item.patch).toMatchObject({ reason: "overlap" });
	expect(seen.some((v) => v.patch.id === c && v.location?.version === 1)).toBe(
		true,
	);
	expect(ws.read(path).text).toContain("繁复且抽象，待调整");
});

test("whole-block before guard and persisted conflict after restart", async () => {
	const { ws, patches, root, runtime, sessionId } = await setup();
	const block = (await sourceBlocks(ws)).find((b) => b.text.includes("第一段"));
	if (!block) throw new Error("missing paragraph");
	const id = await patches.propose(sessionId)({ block }, { after: "全段替换" });
	change(ws, "繁复", "过长");
	expect(await patches.accept(id)).toMatchObject({
		outcome: "conflicted",
		item: { patch: { reason: "text_changed" } },
	});
	expect(ws.read(path).text).toContain("过长");
	const [loaded] = await AgentSession.load(root, runtime);
	expect(loaded?.patches.get(id)?.status).toBe("conflicted");
});

test("external edits immediately before acceptance cannot be overwritten", async () => {
	const { ws, root, propose, patches } = await setup();
	const id = await propose("结果", "结论");
	const text = original.replace("结果", "外部改动");
	await writeFile(join(root, path), text);
	expect((await patches.accept(id)).outcome).toBe("conflicted");
	expect(ws.read(path).text).toBe(text);
});

test("unavailable history stops the write, snapshot failure reports an applied patch", async () => {
	const { ws, history, propose, patches } = await setup();
	const id = await propose("结果", "结论");
	vi.spyOn(history, "status").mockResolvedValueOnce({
		state: "missing",
		needsIgnore: false,
		oversized: [],
	});
	await expect(patches.accept(id)).rejects.toMatchObject({
		code: "history_disabled",
	});
	expect(ws.read(path).text).toBe(original);
	vi.spyOn(history, "snapshot").mockRejectedValueOnce(new Error("snapshot"));
	expect(await patches.accept(id)).toMatchObject({
		outcome: "snapshot_failed",
		item: { patch: { status: "accepted" } },
	});
	expect(ws.read(path).text).toContain("结论");
	await expect(patches.accept(id)).rejects.toMatchObject({
		code: "patch_closed",
	});
});

test("selection splits by block and source reads never follow links", async () => {
	const { ws, root } = await setup();
	const p = { path, version: 0, range: { from: 0, to: original.length } };
	const { anchors } = await selection(ws, p);
	expect(
		await locateBlock(ws, blockId.parse("b_00000000000000000000000000")),
	).toBeNull();
	const first = anchors[0];
	if (!first) throw Error("missing selection");
	expect(await locateBlock(ws, first.blockId)).toMatchObject({
		path,
		version: 0,
		range: { from: 0, to: first.quote.length },
	});
	expect(anchors.map((a) => a.quote)).toEqual(original.trim().split("\n\n"));
	await expect(selection(ws, { ...p, version: 1 })).rejects.toMatchObject({
		code: "version_conflict",
	});
	await expect(
		attachments(ws, Array(9).fill(anchors[0])),
	).rejects.toMatchObject({ code: "selection_too_large" });
	expect(historyPath.safeParse(".leaf/sessions/a.jsonl").success).toBe(false);
	await symlink("/etc/passwd", join(root, "other.tex"));
	ws.scan("poll");
	expect((await sourceBlocks(ws)).every((b) => b.path === path)).toBe(true);
});

test("a competing write during resolution invalidates the accepted version", async () => {
	const { ws, patches, propose } = await setup();
	const id = await propose("结果", "结论");
	const resolve = ws.resolve.bind(ws);
	vi.spyOn(ws, "resolve").mockImplementationOnce(async (anchor) => {
		const loc = await resolve(anchor);
		change(ws, "第一段", "改写的第一段");
		return loc;
	});
	await expect(patches.accept(id)).rejects.toMatchObject({
		code: "version_conflict",
	});
	expect(ws.read(path).text).toBe(original.replace("第一段", "改写的第一段"));
	expect((await patches.accept(id)).outcome).toBe("accepted");
});

test("overlapping targets across sessions are invalidated together", async () => {
	const { root, patches, session, sessionId, sessions, runtime, propose } =
		await setup();
	const other = await AgentSession.create(root, session.session.model, runtime);
	sessions.set(other.session.id, other);
	const one = await propose("繁复", "冗长");
	const two = await propose("用语繁复", "繁琐", other.session.id);
	await expect(
		patches.acceptAll({ sessionId, ids: [one, two] }),
	).rejects.toMatchObject({ code: "patch_not_found" });
	expect((await patches.accept(one)).outcome).toBe("accepted");
	expect(other.patches.get(two)).toMatchObject({
		status: "conflicted",
		reason: "overlap",
	});
});
