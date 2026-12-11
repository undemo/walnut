import assert from "node:assert/strict";
import {
	cp,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { RpcClient } from "../../packages/protocol/src/index.ts";
import { chapter, startServer } from "../e2e/session.mjs";
import { terminalFrames } from "./frames.mjs";
import { sample } from "./sample.mjs";

const [profile, mode, project] = process.argv.slice(2),
	out = join("out/p2/resources", profile);
const scratch = await mkdtemp("/tmp/leaf-preview-stress-");
const events = await mkdtemp("/tmp/leaf-c-frames-");
const history = [];
async function until(predicate) {
	const end = Date.now() + 90000;
	do {
		const frame = history.find(predicate);
		if (frame) return frame;
		await pause(15);
	} while (Date.now() < end);
	throw Error(`等待修订超时 ${JSON.stringify(history.at(-1)?.diagnostics)}`);
}
async function typing(rpc, first) {
	const doc = await rpc.call("doc.open", { path: chapter });
	const marks = ["H22aA", "H22bA", "H22cA"];
	for (let i = 0; i < 300; i++) {
		const sent = performance.now(),
			at = doc.text.indexOf("} ", doc.text.indexOf(marks[i % 3])) + 2;
		assert.ok(at > 1);
		const changes = [at, [0, "仍"], doc.text.length - at];
		const response = await rpc.call("doc.push", {
			path: chapter,
			version: doc.version++,
			visiblePage: 10,
			updates: [{ clientID: "stress", changes }],
		});
		assert.ok(response.accepted);
		doc.text = `${doc.text.slice(0, at)}仍${doc.text.slice(at)}`;
		await pause(Math.max(0, 80 + sent - performance.now()));
	}
	const end = await until(
		(f) => f.revision === first.revision + 300 && f.stage === "converged",
	);
	assert.deepEqual(end.diagnostics, []);
	const live = new Set(
		history
			.filter((f) => f.stage === "live" && f.revision > first.revision)
			.map((f) => f.revision),
	);
	return { keys: 300, marks, last: end.revision, liveRevisions: [...live] };
}
async function density(rpc, first, url) {
	await rpc.call("preview.setScale", { scale: 2 });
	const two = await until(
			(f) => f.revision > first.revision && f.stage === "converged",
		),
		high = new RpcClient(url);
	try {
		await high.call("preview.setScale", { scale: 3 });
		const three = await until(
			(f) => f.revision > two.revision && f.stage === "converged",
		);
		assert.equal(three.pages.length, 59);
		assert.deepEqual(three.diagnostics, []);
		const image = await fetch(high.pageUrl(three.pages[9].hash, 3));
		assert.ok(image.ok);
		const width = Buffer.from(await image.arrayBuffer()).readUInt32BE(16);
		assert.ok(Math.abs(width - 595.5 * 3) < 2);
		high.socket.close();
		const restored = await until(
			(f) => f.revision > three.revision && f.stage === "converged",
		);
		assert.deepEqual(restored.pages, two.pages);
		return { pages: three.pages.length, width, scales: [2, 3, 2] };
	} finally {
		high.socket.close();
	}
}
function summarize(samples) {
	const peak = samples.reduce((a, b) => (a.totalKiB > b.totalKiB ? a : b));
	const overlap = samples.filter(
		(s) => Object.keys(s.groups).length >= 2 && s.fullKiB > 0,
	).length;
	const groups = samples.flatMap((s) => Object.values(s.groups));
	const peakWorkers = Math.max(...groups.map((g) => g.workers)),
		peakAllWorkersPrivateKiB = Math.max(
			...groups.map((g) => g.workerPrivateKiB),
		);
	const peakSnapshots = Math.max(...groups.map((g) => g.snapshots));
	const peakSnapshotKiB = Math.max(...groups.map((g) => g.snapshotKiB));
	const peakWithExitingKiB = Math.max(
		...groups.map((g) => g.snapshotKiB + g.exitingSnapshotKiB),
	);
	return {
		peak,
		overlap,
		peakShmBytes: Math.max(...samples.map((s) => s.shmBytes)),
		peakWorkers,
		peakAllWorkersPrivateKiB,
		peakSnapshots,
		peakSnapshotKiB,
		peakWithExitingKiB,
	};
}
async function measure(server, rpc, url, samples) {
	const first = await until((f) => f.stage === "converged");
	assert.equal(first.pages.length, mode === "typing" ? 20 : 59);
	assert.deepEqual(first.diagnostics, []);
	const failed = Promise.withResolvers();
	const timer = setInterval(() => {
		try {
			samples.push(sample(server.pid, mode === "typing"));
		} catch (error) {
			failed.reject(error);
		}
	}, 25);
	try {
		const scenario =
			mode === "typing" ? typing(rpc, first) : density(rpc, first, url);
		return await Promise.race([scenario, failed.promise]);
	} finally {
		clearInterval(timer);
		samples.push(sample(server.pid, mode === "typing"));
	}
}
await mkdir(out, { recursive: true });
const shmBefore = await readdir("/dev/shm"),
	result = { profile, mode, shmBefore, faults: [] },
	samples = [];
try {
	if (mode === "typing") {
		await cp("fixtures/zh-thesis", scratch, { recursive: true });
		process.env.LEAF_MEASURE_EVENTS = events;
		process.env.LEAF_MEASURE_ENGINE =
			process.env.LEAF_TEXPRESSO ?? "/texpresso/live2/build/texpresso";
		process.env.LEAF_TEXPRESSO = fileURLToPath(
			new URL("./capture-frames", import.meta.url),
		);
	}
	process.env.LEAF_CHECKPOINT_ACCOUNTING = "1";
	const server = startServer(
		mode === "typing" ? scratch : project,
		"/cache",
		(entry) => {
			if (entry.msg === "preview.fallback")
				result.faults.push({ revision: entry.revision, reason: entry.err });
		},
	);
	try {
		const url = await server.ready,
			rpc = new RpcClient(url);
		rpc.on("preview.frame", (f) => history.push(f));
		try {
			result.scenario = await measure(server, rpc, url, samples);
		} finally {
			rpc.socket.close();
		}
	} finally {
		await server.close();
	}
} finally {
	await rm(scratch, { recursive: true, force: true });
	result.terminals = await terminalFrames(events);
	await rm(events, { recursive: true, force: true });
	result.shmAfter = await readdir("/dev/shm");
	result.memoryEvents = await readFile("/sys/fs/cgroup/memory.events", "utf8");
	if (samples.length) Object.assign(result, summarize(samples));
	await writeFile(
		join(out, `${mode}-samples.jsonl`),
		`${samples.map((s) => JSON.stringify(s)).join("\n")}\n`,
	);
	await writeFile(join(out, `${mode}.json`), JSON.stringify(result, null, 2));
}
assert.deepEqual(result.shmAfter, shmBefore);
assert.deepEqual(result.faults, []);
if (mode === "typing") {
	assert.ok(result.terminals.some((g) => g.incremental > 0));
	assert.ok(result.terminals.every((g) => g.empty.length === 0));
}
assert.ok(result.peak.totalKiB * 1024 <= 1.5e9);
assert.match(result.memoryEvents, /^oom_kill 0$/m);
assert.ok(result.peakWorkers <= 32);
assert.ok(result.peakSnapshots > 0 && result.peakWithExitingKiB <= 64 * 1024);
if (mode === "density") assert.ok(result.overlap > 0);
