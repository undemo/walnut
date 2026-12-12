import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { RpcClient } from "../../packages/protocol/src/index.ts";
import { chapter, startServer } from "../e2e/session.mjs";

const large = process.argv[2] === "images";
const samples = {
	snapshot: [],
	milestone: [],
	list: [],
	diff: [],
	block: [],
	file: [],
	project: [],
	changedImages: [],
};
const root = await mkdtemp("/tmp/leaf-history-timing-");
await cp("fixtures/zh-thesis", root, { recursive: true });
if (large) await writeImages();
async function writeImages() {
	for (let i = 0; i < 2; i++)
		await writeFile(
			join(root, `figures/${i}.ppm`),
			Buffer.concat([
				Buffer.from("P6\n4096 3413\n255\n"),
				randomBytes(4096 * 3413 * 3),
			]),
		);
}
const server = startServer(
	root,
	"/cache",
	(e) => {
		if (e.msg === "history.snapshot" && samples.snapshot.length < 20)
			samples.snapshot.push(e.totalMs);
	},
	"scripts/history/server.mjs",
);

async function record(name, rpc, method, params) {
	const start = performance.now();
	const value = await rpc.call(method, params);
	samples[name].push(performance.now() - start);
	return value;
}
async function edit(rpc, i) {
	const doc = await rpc.call("doc.open", { path: chapter });
	const at = doc.text.indexOf("保留方向未决");
	assert.ok(at > 0);
	const changes = [at, [0, `第${i}次`], doc.text.length - at];
	const r = await rpc.call("doc.push", {
		path: chapter,
		version: doc.version,
		visiblePage: 10,
		updates: [{ clientID: "bench", changes }],
	});
	assert.ok(r.accepted);
}
function report() {
	for (const [key, row] of Object.entries(samples)) {
		if (!row.length) continue;
		const sorted = row.toSorted((a, b) => a - b);
		console.log(
			"RESULT",
			key,
			row.length,
			sorted[Math.ceil(row.length * 0.5) - 1],
			sorted[Math.ceil(row.length * 0.95) - 1],
		);
	}
	return writeFile(
		`out/p4/stage2/${large ? "images" : "operations"}.json`,
		JSON.stringify(samples, null, 2),
	);
}
async function restore(rpc, entry, kind) {
	const diff = await rpc.call("history.diff", { from: entry, to: "current" });
	const file = diff.files.find((x) => x.path === chapter);
	const scope =
		kind === "project"
			? "project"
			: kind === "block"
				? file.blocks[0].restore
				: file.restore;
	assert.ok(scope);
	const result = await record(kind, rpc, "history.restore", {
		entry,
		scope,
		currentTree: diff.currentTree,
	});
	assert.ok(result.undo);
	const remaining = await rpc.call("history.diff", {
		from: entry,
		to: "current",
		path: chapter,
	});
	assert.equal(remaining.files.length, 0);
}

async function run(rpc) {
	await rpc.call("project.open", { root: "." });
	await rpc.call("history.init", {});
	const end = Date.now() + 30000;
	while ((await rpc.call("preview.current", {}))?.stage !== "converged") {
		assert.ok(Date.now() < end);
		await pause(80);
	}
	const first = await rpc.call("history.createMilestone", { name: "初稿" });
	assert.equal(
		execFileSync("git", ["status", "--short"], { cwd: root, encoding: "utf8" }),
		"",
	);
	await snapshots(rpc, first);
	await milestoneLoop(rpc);
	for (const kind of large ? ["project"] : ["block", "file", "project"]) {
		for (let i = 1; i <= 20; i++) {
			await edit(rpc, i + 30);
			await restore(rpc, first.id, kind);
		}
	}
	if (large) await changedImages(rpc, first.id);
	checkLog();
}

async function changedImages(rpc, entry) {
	await writeImages();
	const diff = () => rpc.call("history.diff", { from: entry, to: "current" });
	const { currentTree, files } = await diff();
	assert.equal(files.filter((f) => f.path.endsWith(".ppm")).length, 2);
	await record("changedImages", rpc, "history.restore", {
		entry,
		currentTree,
		scope: "project",
	});
	assert.equal(
		(await diff()).files.filter((f) => f.path.endsWith(".ppm")).length,
		0,
	);
}

async function snapshots(rpc, first) {
	const seen = [];
	rpc.on("history.changed", (e) => {
		if (e.entry?.source === "idle") seen.push(e.entry);
	});
	let last = first;
	for (let i = 1; i <= 20; i++) {
		await edit(rpc, i);
		const end = Date.now() + 10000;
		while (seen.length < i && Date.now() < end) await pause(10);
		assert.equal(seen.length, i);
		const current = seen.at(-1);
		await record("diff", rpc, "history.diff", {
			from: last.id,
			to: current.id,
		});
		last = current;
	}
}
function checkLog() {
	const log = execFileSync("git", ["log", "--format=%s"], {
		cwd: root,
		encoding: "utf8",
	})
		.trim()
		.split("\n");
	assert.equal(log.length, 21);
	assert.ok(log.every((m) => m === "初稿" || m.startsWith("版本")));
	console.log("git log", log);
}

async function milestoneLoop(rpc) {
	for (let i = 0; i < 20; i++) {
		await edit(rpc, i + 21);
		await record("milestone", rpc, "history.createMilestone", {
			name: `版本${i}`,
		});
	}
	for (let i = 0; i < 20; i++) {
		const page = await record("list", rpc, "history.list", {});
		assert.equal(page.entries.length, 30);
	}
}
try {
	const rpc = new RpcClient(await server.ready);
	try {
		await run(rpc);
		await report();
	} finally {
		rpc.socket.close();
	}
} finally {
	await server.close();
	await rm(root, { recursive: true, force: true });
}
