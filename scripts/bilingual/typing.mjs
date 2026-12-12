import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { loadavg } from "node:os";
import { setTimeout as pause } from "node:timers/promises";
import { RpcClient } from "../../packages/protocol/src/index.ts";
import { startServer } from "../e2e/session.mjs";
import { measureTyping, until } from "../resources/keys.mjs";

async function typeChinese(rpc, path) {
	const doc = await rpc.call("doc.open", { path });
	const offset = doc.text.indexOf("设定河岸");
	assert.ok(offset >= 0);
	const keys = [];
	for (let i = 0; i < 300; i++) {
		const start = performance.now();
		const changes = [offset + i, [0, "仍"], doc.text.length - offset];
		const { accepted } = await rpc.call("doc.push", {
			path,
			version: doc.version++,
			updates: [{ clientID: "shadow", changes }],
		});
		assert.ok(accepted);
		keys.push({ start, ms: performance.now() - start });
		await pause(Math.max(0, 80 + start - performance.now()));
	}
	const durations = keys.map((k) => k.ms).toSorted((a, b) => a - b);
	return { keys, ms: [durations[149], durations[284]] };
}

async function measure(rpc) {
	const frames = [];
	let progress;
	rpc.on("preview.frame", (f) => frames.push({ ...f, at: performance.now() }));
	rpc.on("bilingual.progress", (p) => {
		progress = p;
	});
	await rpc.call("project.open", { root: "." });
	await rpc.call("history.init", {});
	await rpc.call("bilingual.init", { direction: "en-to-zh" });
	await until(
		() =>
			progress?.state === "completed" && frames.at(-1)?.stage === "converged",
	);
	const { shadow } = await rpc.call("bilingual.status", {
		path: "sections/study1.tex",
	});
	assert.ok(shadow);
	const loadBefore = loadavg();
	const [primary, zh] = await Promise.all([
		measureTyping(rpc, frames),
		typeChinese(rpc, shadow.path),
	]);
	const result = { ...primary, zh, progress, loadBefore, loadAfter: loadavg() };
	await mkdir("out/p6/stage2", { recursive: true });
	await writeFile("out/p6/stage2/typing.json", JSON.stringify(result, null, 2));
	console.log(
		"SUMMARY",
		JSON.stringify(result, (k, v) => (k === "keys" ? undefined : v)),
	);
	assert.equal(primary.delivered, 300);
	assert.ok(primary.ms[0] <= 13.53 * 1.2 && primary.ms[1] <= 18.31 * 1.2);
}
const project = await mkdtemp("/tmp/leaf-p6-typing-");
await cp("fixtures/zh-thesis", project, { recursive: true });
execFileSync("git", ["init", "-q", project]);
const server = startServer(
	project,
	"/cache",
	undefined,
	"scripts/bilingual/typing-server.mjs",
);
try {
	const rpc = new RpcClient(await server.ready);
	try {
		await measure(rpc);
	} finally {
		rpc.socket.close();
	}
} finally {
	await server.close();
	await rm(project, { recursive: true, force: true });
}
