import { execFileSync } from "node:child_process";
import { cp, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import {
	filePath,
	type HistoryEntry,
	type Payload,
	type PreviewFrame,
	RpcClient,
	type Session,
} from "@leaf/protocol";
import { expect, it, vi } from "vitest";
import { serve } from "./index.ts";

const path = filePath.parse("sections/study3.tex");
const before = "靠岸容易作业";
const after = "在岸边作业方便";

async function preview(rpc: RpcClient, revision: number) {
	let result: PreviewFrame | null = null;
	await vi.waitFor(
		async () => {
			result = await rpc.call("preview.current", {});
			expect(result?.stage).toBe("converged");
			expect(result?.revision).toBeGreaterThanOrEqual(revision);
		},
		{ timeout: 30000, interval: 80 },
	);
	if (!result) throw Error("missing frame");
	return result as PreviewFrame;
}

async function createSession(rpc: RpcClient) {
	const {
		models: [model],
	} = await rpc.call("agent.listModels", {});
	if (!model) throw Error("missing model");
	const {
		session: { id: sessionId },
	} = await rpc.call("agent.createSession", { model });
	return sessionId;
}
async function propose(rpc: RpcClient, observer: RpcClient) {
	const notes: Payload<"agent.event">[] = [];
	const changed: Payload<"patch.changed">[] = [];
	observer.on("agent.event", (notice) => notes.push(notice));
	observer.on("patch.changed", (notice) => changed.push(notice));
	const sessionId = await createSession(rpc);
	const { text, version } = await rpc.call("doc.open", { path });
	const from = text.indexOf(before);
	const range = { from, to: from + before.length };
	const { anchors } = await rpc.call("agent.selection", {
		path,
		version,
		range,
	});
	expect(anchors[0]?.quote).toBe(before);
	const { runId } = await rpc.call("agent.prompt", {
		sessionId,
		text: "请精简这段",
		anchors,
	});
	await vi.waitFor(() => expect(notes.at(-1)?.event.type).toBe("end"), {
		timeout: 5000,
	});
	expect(notes.every((n, i) => n.runId === runId && n.seq === i + 1)).toBe(
		true,
	);
	expect(notes.at(-1)?.event).toMatchObject({
		reason: "completed",
		usage: { requests: 2 },
	});
	const {
		items: [item],
	} = await observer.call("patch.list", { sessionId });
	if (item?.patch.origin !== "agent") throw Error("missing agent proposal");
	expect(changed[0]?.item).toEqual(item);
	expect(item.location).toEqual({ version, range });
	expect(item.patch).toMatchObject({ before, after, status: "proposed" });
	expect((await rpc.call("doc.open", { path })).text).toBe(text);
	return item.patch;
}

async function verify(root: string, rpc: RpcClient, observer: RpcClient) {
	await checkFiles(rpc.address);
	const first = await preview(rpc, 0);
	const milestone = await rpc.call("history.createMilestone", {
		name: "修改前",
	});
	const patch = await propose(rpc, observer);
	const updates: Payload<"doc.updates">[] = [];
	observer.on("doc.updates", (e) => updates.push(e));
	const accepted = await rpc.call("patch.accept", { id: patch.id });
	if (accepted.outcome !== "accepted") throw Error(accepted.outcome);
	const next = await preview(rpc, first.revision + 1);
	expect(next.pages).not.toEqual(first.pages);
	expect(next.diagnostics).toEqual([]);
	expect(updates.at(-1)?.origin).toBe("agent");
	expect((await observer.call("doc.open", { path })).text).toContain(after);
	const { entries } = await rpc.call("history.list", {});
	expect(entries).toContainEqual(
		expect.objectContaining({ id: accepted.snapshotId, source: "agent" }),
	);
	await rollback(
		root,
		rpc,
		observer,
		patch.sessionId,
		milestone.id,
		accepted.snapshotId,
	);
	return patch.sessionId;
}

async function rollback(
	root: string,
	rpc: RpcClient,
	observer: RpcClient,
	sessionId: Session["id"],
	entry: HistoryEntry["id"],
	snapshot: HistoryEntry["id"],
) {
	const sessions = execFileSync(
		"git",
		["ls-tree", "-r", snapshot, "--", ".leaf/sessions"],
		{ cwd: root, encoding: "utf8" },
	);
	expect(sessions).toBe("");
	const file = join(root, ".leaf/sessions", `${sessionId}.jsonl`);
	const log = await readFile(file, "utf8");
	const { currentTree } = await rpc.call("history.diff", {
		from: entry,
		to: "current",
	});
	if (!currentTree) throw Error("missing tree");
	await rpc.call("history.restore", {
		scope: "project",
		entry,
		currentTree,
	});
	expect((await observer.call("doc.open", { path })).text).toContain(before);
	expect(await readFile(file, "utf8")).toBe(log);
}

async function restart(root: string, id: Session["id"]) {
	const server = await serve(
		root,
		0,
		"127.0.0.1",
		undefined,
		undefined,
		createModels(),
	);
	const rpc = new RpcClient(server.url);
	try {
		const state = await rpc.call("agent.getSession", { sessionId: id });
		expect(state.runs[0]?.events.at(-1)).toMatchObject({
			type: "end",
			reason: "completed",
		});
		const patches = await rpc.call("patch.list", { sessionId: id });
		expect(patches.items[0]?.patch.status).toBe("accepted");
	} finally {
		rpc.socket.close();
		await server.close();
	}
}

async function checkFiles(address: URL) {
	const url = new URL("/file", address);
	url.searchParams.set("path", "figures/profile.png");
	expect((await fetch(url)).status).toBe(403);
	url.search = address.search;
	for (const path of [
		".leaf/sessions/log.jsonl",
		"../main.tex",
		"node_modules/example.txt",
	]) {
		url.searchParams.set("path", path);
		expect((await fetch(url)).status).toBe(404);
	}
}
it("zh-thesis agent RPC broadcasts, refreshes preview, snapshots and restores without rewinding sessions", async () => {
	const root = await mkdtemp(join(tmpdir(), "leaf-agent-"));
	await cp("fixtures/zh-thesis", root, { recursive: true });
	execFileSync("git", ["init", "-q", root]);
	const models = createModels();
	const fake = fauxProvider();
	models.setProvider(fake.provider);
	fake.setResponses([
		fauxAssistantMessage(
			fauxToolCall("propose_edit", { selection: 1, after }),
			{ stopReason: "toolUse" },
		),
		fauxAssistantMessage("请审阅修改。"),
	]);
	const server = await serve(
		root,
		0,
		"127.0.0.1",
		undefined,
		undefined,
		models,
	);
	const rpc = new RpcClient(server.url);
	const observer = new RpcClient(server.url);
	try {
		let id: Session["id"];
		try {
			await observer.call("project.open", { root: "." });
			await rpc.call("history.init", {});
			id = await verify(root, rpc, observer);
		} finally {
			rpc.socket.close();
			observer.socket.close();
			await server.close();
		}
		await restart(root, id);
	} finally {
		await rm(root, { recursive: true, force: true });
	}
}, 65000);
