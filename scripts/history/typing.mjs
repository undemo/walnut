import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { RpcClient } from "../../packages/protocol/src/index.ts";
import { chapter, startServer } from "../e2e/session.mjs";
import { measureTyping, until } from "../resources/keys.mjs";

const project = await mkdtemp("/tmp/leaf-p4-keys-");
await cp("fixtures/zh-thesis", project, { recursive: true });
const server = startServer(project, "/cache");
const frames = [],
	snapshots = [];

try {
	const rpc = new RpcClient(await server.ready);
	rpc.on("preview.frame", (f) => frames.push({ ...f, at: performance.now() }));
	rpc.on("history.changed", (e) => {
		if (e.entry) snapshots.push({ ...e.entry, at: performance.now() });
	});
	await rpc.call("project.open", { root: "." });
	await rpc.call("history.init", {});
	await until(() => frames.at(-1)?.stage === "converged");
	const initial = await rpc.call("doc.open", { path: chapter });
	const before = await measureTyping(rpc, frames);
	await until(() => snapshots.length === 1);
	const quiet = snapshots[0].at - before.keys.at(-1).start;
	assert.equal(snapshots[0].source, "idle");
	assert.ok(quiet >= 119990);
	const now = await rpc.call("doc.open", { path: chapter });
	await rpc.call("doc.push", {
		path: chapter,
		version: now.version,
		updates: [
			{
				clientID: "reset",
				changes: [[now.text.length, ...initial.text.split("\n")]],
			},
		],
	});
	await until(
		() =>
			frames.at(-1)?.revision === before.first + 301 &&
			frames.at(-1).stage === "converged",
	);
	const after = await measureTyping(rpc, frames);
	assert.equal(snapshots.length, 1);
	await writeFile(
		"out/p4/stage2/typing.json",
		JSON.stringify({ before, after, quiet, snapshots }, null, 2),
	);
	console.log(
		"SUMMARY",
		JSON.stringify({ before, after, quiet }, (k, v) =>
			k === "keys" ? undefined : v,
		),
	);
	rpc.socket.close();
} finally {
	await server.close();
	await rm(project, { force: true, recursive: true });
}
