import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import { RpcClient } from "../../../packages/protocol/src/index.ts";
import { sample } from "../../resources/sample.mjs";
import { startServer } from "../session.mjs";

const [profile, project] = process.argv.slice(2);
const server = startServer(project, "/cache"),
	rpc = new RpcClient(await server.ready);
const samples = [],
	ready = [];
rpc.on("preview.frame", (f) => {
	if (f.syncState === "ready") ready.push(f);
});
const timer = setInterval(
	() => samples.push(sample(server.pid, false, ["xdvipdfmx"])),
	25,
);
async function select(revision) {
	const end = performance.now() + 90000;
	while (!ready.some((f) => f.revision === revision) && performance.now() < end)
		await pause(10);
	const f = ready.find((f) => f.revision === revision);
	assert.equal(f?.pages.length, 59);
	const p = f.pages[3];
	const r = await rpc.call("sync.resolveSelection", {
		revision,
		seq: f.seq,
		page: p.index,
		hash: p.hash,
		rect: { x: 153, y: 242, width: 277, height: 85 },
	});
	assert.ok(r.snapshotUrl);
	const response = await fetch(rpc.snapshotUrl(r.snapshotUrl));
	assert.ok(response.ok);
	assert.ok((await response.arrayBuffer()).byteLength > 100);
}
try {
	await select(1);
	let revision = 1;
	for (const scale of [2, 3, 2]) {
		await rpc.call("preview.setScale", { scale });
		await select(++revision);
	}
} finally {
	clearInterval(timer);
	rpc.socket.close();
	await server.close();
	const peak = samples.reduce((a, b) => (a.totalKiB > b.totalKiB ? a : b));
	const commands = Array.from(new Set(samples.flatMap((s) => s.commands)));
	await writeFile(
		`out/r/p3/stage2/density-ready-${profile}.json`,
		JSON.stringify(
			{
				commands,
				peak,
				samples: samples.map((s) => ({
					at: s.at,
					totalKiB: s.totalKiB,
					commands: s.commands,
				})),
			},
			null,
			2,
		),
	);
	assert.ok(peak.totalKiB * 1024 <= 1.5e9);
	assert.ok(commands.includes("xdvipdfmx"));
}
