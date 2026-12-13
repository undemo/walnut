import assert from "node:assert/strict";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { RpcClient } from "../../../packages/protocol/src/index.ts";
import { serve } from "../../../packages/server/src/index.ts";

const root = await mkdtemp(join(tmpdir(), "leaf-p3-jumps-"));
await cp("fixtures/zh-thesis", root, { recursive: true });
const server = await serve(root),
	rpc = new RpcClient(server.url);
const path = "sections/study4.tex",
	events = [],
	rows = [];
rpc.on("preview.frame", (frame) =>
	events.push({ frame, at: performance.now() }),
);
async function find(revision, stage) {
	const end = performance.now() + 30000;
	do {
		const entry = events.find(
			({ frame: f }) =>
				f.revision === revision &&
				(stage === "ready"
					? f.syncState === "ready"
					: f.stage === "live" && f.pages[9]),
		);
		if (entry) return entry;
		await pause(1);
	} while (performance.now() < end);
	throw Error(`Missing ${stage} for revision ${revision}`);
}
async function key(doc, replacement) {
	const i = doc.text.indexOf("调整仪器", doc.text.indexOf("H22cA")) - 1;
	const sent = performance.now();
	const reply = await rpc.call("doc.push", {
		path,
		version: doc.version++,
		visiblePage: 10,
		updates: [
			{
				clientID: "bench",
				changes: [i, [1, replacement], doc.text.length - i - 1],
			},
		],
	});
	assert.ok(reply.accepted);
	doc.text = doc.text.slice(0, i) + replacement + doc.text.slice(i + 1);
	return sent;
}
async function round(doc) {
	let sent;
	for (const c of "应得可") {
		await pause(80);
		sent = await key(doc, c);
	}
	const revision = 1 + doc.version;
	const live = await find(revision, "live"),
		f = live.frame;
	const from = doc.text.indexOf("H22cA");
	const start = performance.now();
	const jump = await rpc.call("sync.forward", {
		revision,
		seq: f.seq,
		path,
		version: doc.version,
		range: { from, to: from },
	});
	assert.ok(jump.hits.some((h) => h.page === 10 && h.hash === f.pages[9].hash));
	const middle = performance.now();
	const back = await rpc.call("sync.backward", {
		revision,
		seq: f.seq,
		page: 10,
		hash: f.pages[9].hash,
		x: 245,
		y: 660,
	});
	assert.equal(back.target?.path, path);
	assert.equal(back.target?.line, 28);
	const finish = performance.now(),
		ready = await find(revision, "ready");
	return {
		revision,
		liveMs: live.at - sent,
		readyMs: ready.at - sent,
		forwardMs: middle - start,
		backwardMs: finish - middle,
	};
}
try {
	await find(1, "ready");
	const doc = await rpc.call("doc.open", { path });
	for (let i = 0; i < 20; i++) rows.push(await round(doc));
	await writeFile(
		`out/r/p3/stage2/jumps-${process.argv[2]}.json`,
		JSON.stringify(rows, null, 2),
	);
} finally {
	rpc.socket.close();
	await server.close();
	await rm(root, { recursive: true, force: true });
}
