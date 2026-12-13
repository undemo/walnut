import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { RpcClient } from "../../../packages/protocol/src/index.ts";
import { serve } from "../../../packages/server/src/index.ts";

const fixture = JSON.parse(
	await readFile(new URL("regions.json", import.meta.url), "utf8"),
);
const profile = process.argv[2] ?? "normal";
const rows = [];
async function ready(rpc) {
	const end = Date.now() + 30000;
	while (Date.now() < end) {
		const frame = await rpc.call("preview.current", {});
		if (frame?.syncState === "ready") return frame;
		if (frame?.syncState === "unavailable") throw Error(JSON.stringify(frame));
		await pause(10);
	}
	throw Error("定位产物未能就绪");
}
function loose(r) {
	const figure = r.category === "figure" || r.category === "table",
		pad = figure ? 6 : 3,
		offset = figure ? 0 : 2;
	return {
		x: r.rect.x - pad + offset,
		y: r.rect.y - pad + offset,
		width: r.rect.width + 2 * pad,
		height: r.rect.height + 2 * pad,
	};
}
async function checkSnapshot(rpc, url, page, r, root) {
	if (!url) return false;
	assert.equal((await fetch(new URL(url, rpc.address.origin))).status, 403);
	const response = await fetch(rpc.snapshotUrl(url));
	if (!response.ok) return false;
	const crop = Buffer.from(await response.arrayBuffer());
	const original = Buffer.from(
		await (await fetch(rpc.pageUrl(page.hash))).arrayBuffer(),
	);
	const w = original.readUInt32BE(16),
		h = original.readUInt32BE(20);
	const left = Math.floor((r.x * w) / page.width),
		top = Math.floor((r.y * h) / page.height);
	const width = Math.ceil(((r.x + r.width) * w) / page.width) - left,
		height = Math.ceil(((r.y + r.height) * h) / page.height) - top;
	if (crop.readUInt32BE(16) !== width || crop.readUInt32BE(20) !== height)
		return false;
	const file = join(root, ".comparison.png");
	await writeFile(file, original);
	const ref = execFileSync("convert", [
		file,
		"-crop",
		`${width}x${height}+${left}+${top}`,
		"+repage",
		"-depth",
		"8",
		"rgb:-",
	]);
	const actual = execFileSync("convert", ["png:-", "-depth", "8", "rgb:-"], {
		input: crop,
	});
	return ref.equals(actual);
}
async function resolve(rpc, frame, region, rect, variant, round) {
	console.log(JSON.stringify({ measure: region.id, variant, round }));
	const page = frame.pages.find((p) => p.index === region.page);
	return await rpc.call("sync.resolveSelection", {
		revision: frame.revision,
		seq: frame.seq,
		page: page.index,
		hash: page.hash,
		rect,
	});
}
async function query(rpc, frame, region, rect, root, variant) {
	const page = frame.pages[region.page - 1];
	const got = await resolve(rpc, frame, region, rect, variant, 1);
	const items = [];
	for (const item of got.items) {
		const { text } = await rpc.call("doc.open", { path: item.path });
		const blocks = await rpc.call("doc.blocks", {
			path: item.path,
			version: item.version,
		});
		const block = blocks.blocks.find((b) => b.id === item.anchor.blockId);
		assert.equal(item.anchor.path, item.path);
		const literal = text.slice(item.range.from, item.range.to);
		assert.equal(
			item.anchor.quote,
			["equation", "environment"].includes(block?.kind) ? "" : literal,
		);
		items.push({
			blockId: item.anchor.blockId,
			anchorQuote: item.anchor.quote,
			path: item.path,
			kind: block?.kind,
			range: item.range,
			quote: literal,
			confidence: item.confidence,
			line: item.lineRange.from,
		});
	}
	const image = ["table", "figure"].includes(region.category);
	const screenshot = image
		? await checkSnapshot(rpc, got.snapshotUrl, page, rect, root)
		: !got.snapshotUrl;
	return { items, screenshot };
}
function matches(a, b) {
	return (
		a.length === b.length &&
		a.every(
			(v, i) =>
				v.path === b[i].path &&
				v.kind === b[i].kind &&
				v.range.from === b[i].range.from &&
				v.range.to === b[i].range.to &&
				v.quote === b[i].quote,
		)
	);
}
async function verify(rpc, frame, region, root) {
	const page = frame.pages[region.page - 1];
	assert.equal(page.hash, region.pageHash);
	const original = await query(
			rpc,
			frame,
			region,
			region.rect,
			root,
			"original",
		),
		relaxed = await query(rpc, frame, region, loose(region), root, "loose");
	rows.push({
		id: region.id,
		category: region.category,
		pass: matches(original.items, region.expected) && original.screenshot,
		same: matches(original.items, relaxed.items) && relaxed.screenshot,
		original,
		relaxed,
	});
}
async function run(name) {
	const root = await mkdtemp("/tmp/leaf-p3-replay-");
	await cp(join("fixtures", name), root, { recursive: true });
	for (const [path, hash] of Object.entries(fixture.hashes[name]))
		assert.equal(
			createHash("sha256")
				.update(await readFile(join(root, path)))
				.digest("hex"),
			hash,
		);
	const server = await serve(root),
		rpc = new RpcClient(server.url);
	try {
		const frame = await ready(rpc);
		const regions = fixture.regions.filter((r) => r.sample === name);
		for (const region of regions) await verify(rpc, frame, region, root);
		for (let round = 2; round <= 5; round++)
			for (const region of regions) {
				const r = await resolve(
					rpc,
					frame,
					region,
					region.rect,
					"original",
					round,
				);
				assert.equal(r.items.length, region.expected.length);
			}
	} finally {
		rpc.socket.close();
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
}
for (const name of ["zh-thesis", "en-ieee"]) await run(name);
await writeFile(
	`out/r/p3/stage2/regions-${profile}.json`,
	JSON.stringify(rows, null, 2),
);
assert.ok(rows.filter((r) => r.pass).length >= 27);
