import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { RpcClient } from "../../packages/protocol/src/index.ts";
import { startServer } from "../e2e/session.mjs";
import { measureTyping, until } from "../resources/keys.mjs";

const project = await mkdtemp("/tmp/leaf-p5-keys-");
await cp("fixtures/zh-thesis", project, { recursive: true });
execFileSync("git", ["init", "-q", project]);
const server = startServer(
	project,
	"/cache",
	undefined,
	"scripts/agent/typing-server.mjs",
);

function summarize({ deltas, result, frames, reason, loadAfter, loadBefore }) {
	const active = deltas.filter(
		(t) => t >= result.keys[0].start && t <= result.keys.at(-1).start,
	);
	assert.ok(active.length > 0);
	assert.deepEqual(frames.at(-1).diagnostics, []);
	return {
		...result,
		loadBefore,
		loadAfter,
		stream: {
			deltas: active.length,
			first: deltas[0],
			last: deltas.at(-1),
			reason,
		},
	};
}
async function run(rpc) {
	const frames = [],
		deltas = [];
	let reason;
	rpc.on("preview.frame", (f) => frames.push({ ...f, at: performance.now() }));
	rpc.on("agent.event", ({ event }) => {
		if (event.type === "text") deltas.push(performance.now());
		if (event.type === "end") reason = event.reason;
	});
	await rpc.call("project.open", { root: "." });
	await rpc.call("history.init", {});
	const {
		models: [model],
	} = await rpc.call("agent.listModels", {});
	const {
		session: { id: sessionId },
	} = await rpc.call("agent.createSession", { model, thinking: "off" });
	await until(() => frames.at(-1)?.stage === "converged");
	const { runId } = await rpc.call("agent.prompt", {
		sessionId,
		text: "简述论文框架",
		anchors: [],
	});
	await until(() => deltas.length || reason);
	assert.ok(deltas.length);
	const loadBefore = loadavg();
	const result = await measureTyping(rpc, frames);
	assert.equal(reason, undefined);
	const loadAfter = loadavg();
	await rpc.call("agent.abort", { sessionId, runId });
	await until(() => reason);
	assert.equal(reason, "aborted");
	return summarize({ deltas, result, frames, reason, loadAfter, loadBefore });
}
try {
	const rpc = new RpcClient(await server.ready);
	const result = await run(rpc);
	await mkdir("out/p5/stage2", { recursive: true });
	await writeFile("out/p5/stage2/typing.json", JSON.stringify(result, null, 2));
	console.log(
		"SUMMARY",
		JSON.stringify(result, (k, v) => (k === "keys" ? undefined : v)),
	);
	rpc.socket.close();
} finally {
	await server.close();
	await rm(project, { force: true, recursive: true });
}
