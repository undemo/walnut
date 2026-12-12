import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { ChangeSet } from "@codemirror/state";
import { filePath, type PreviewFrame, RpcClient, update } from "@leaf/protocol";
import { expect, it } from "vitest";
import { serve } from "./index.ts";

const path = filePath.parse("sections/study4.tex");
const prefix = filePath.parse("sections/study1.tex");
const rect = { x: 239.34, y: 652.46, width: 71.81, height: 14.19 };
function page(f: PreviewFrame, number: number) {
	const p = f.pages.find((p) => p.index === number);
	if (!p) throw Error("Missing page");
	return { revision: f.revision, seq: f.seq, page: number, hash: p.hash };
}
async function wait(rpc: RpcClient, revision: number, live = false) {
	const end = Date.now() + 25000;
	do {
		const f = await rpc.call("preview.current", {});
		if (
			f &&
			f.revision === revision &&
			(live ? f.stage === "live" : f.syncState === "ready")
		)
			return f;
		await pause(5);
	} while (Date.now() < end);
	throw Error("Missing preview revision");
}
async function input(rpc: RpcClient, from: number, to: number, insert: string) {
	const doc = await rpc.call("doc.open", { path });
	const changes = ChangeSet.of({ from, to, insert }, doc.text.length).toJSON();
	expect(
		await rpc.call("doc.push", {
			path,
			version: doc.version,
			visiblePage: 10,
			updates: [update.parse({ clientID: "sync", changes })],
		}),
	).toEqual({ accepted: true });
}
async function capture(rpc: RpcClient, f: PreviewFrame) {
	const p = page(f, 10);
	// The row starts at 654.3 pt. The gap just above it still belongs to line 28.
	for (const y of [660, 652]) {
		const click = await rpc.call("sync.backward", { ...p, x: 245, y });
		expect(click.target).toMatchObject({ path, line: 28, version: 0 });
	}
	const blank = await rpc.call("sync.backward", { ...p, x: 245, y: 268 });
	expect(blank.target).toBeNull();
	const result = await rpc.call("sync.resolveSelection", { ...p, rect });
	const item = result.items[0];
	if (!item) throw Error("Missing PDF selection");
	expect(item.anchor.quote).toBe("值得调整仪器");
	const figure = await rpc.call("sync.resolveSelection", {
		...page(f, 4),
		rect: { x: 153, y: 242, width: 277, height: 85 },
	});
	if (!figure.snapshotUrl) throw Error("Missing figure");
	expect(figure.items.map((item) => item.confidence)).toEqual([1]);
	const detail = await rpc.call("sync.resolveSelection", {
		...page(f, 4),
		rect: { x: 260, y: 280, width: 12, height: 12 },
	});
	expect(
		detail.items.map((item) => [item.anchor.blockId, item.confidence]),
	).toEqual([[figure.items[0]?.anchor.blockId, 1 / 2]]);
	const url = rpc.snapshotUrl(figure.snapshotUrl);
	expect((await fetch(url)).status).toBe(200);
	return { item, url };
}
async function initialPrefix(rpc: RpcClient, f: PreviewFrame) {
	const { text } = await rpc.call("doc.open", { path: prefix });
	const from = text.indexOf("H04cA");
	const result = await rpc.call("sync.forward", {
		...f,
		path: prefix,
		version: 0,
		range: { from, to: from },
	});
	const hit = result.hits.find((h) => h.page === 3 && h.rect.width > 100);
	if (!hit) throw Error("Missing prefix line");
	return { ...page(f, 3), x: 245, y: hit.rect.y + hit.rect.height / 2 };
}
async function editAndJump(rpc: RpcClient, f: PreviewFrame, at: number) {
	const point = await initialPrefix(rpc, f);
	await input(rpc, at, at, "\n仍");
	const p = page(f, 10);
	const [retained, live] = await Promise.all([
		rpc.call("sync.backward", point),
		wait(rpc, f.revision + 1, true),
		expect(
			rpc.call("sync.backward", { ...p, x: 245, y: 660 }),
		).rejects.toMatchObject({ code: "sync_pending" }),
		expect(
			rpc.call("sync.resolveSelection", { ...p, rect }),
		).rejects.toMatchObject({ code: "sync_pending" }),
		expect(rpc.call("doc.blocks", { path, version: 0 })).rejects.toMatchObject({
			code: "version_conflict",
		}),
	]);
	expect(retained.target).toMatchObject({ path: prefix, line: 36 });
	const hits = await rpc.call("sync.forward", {
		...live,
		path,
		version: 1,
		range: { from: at + 2, to: at + 2 },
	});
	expect(hits.hits).toHaveLength(1);
	expect(hits.hits[0]?.page).toBe(10);
	expect(hits.hits[0]?.rect.height).toBeGreaterThan(80);
	await wait(rpc, f.revision + 1);
}
it("uses the retained third page immediately after editing page ten and resolves the same source quote after a newline", async () => {
	const dir = await mkdtemp(join(tmpdir(), "leaf-sync-"));
	await cp("fixtures/zh-thesis", dir, { recursive: true });
	const server = await serve(dir),
		rpc = new RpcClient(server.url);
	try {
		const f = await wait(rpc, 1),
			{ item, url } = await capture(rpc, f);
		await editAndJump(rpc, f, item.range.from);
		expect((await fetch(url)).status).toBe(404);
		const moved = await rpc.call("sync.resolveAnchor", { anchor: item.anchor });
		expect(moved).toMatchObject({
			status: "resolved",
			version: 1,
			lineRange: { from: 29, to: 29 },
			range: { from: item.range.from + 2, to: item.range.to + 2 },
		});
		await rpc.call("preview.setEngine", { engine: "full" });
		const full = await wait(rpc, 3);
		const forward = await rpc.call("sync.forward", {
			...full,
			path,
			version: 1,
			range: { from: item.range.from + 2, to: item.range.to + 2 },
		});
		expect(forward.hits.some((h) => h.page === 10)).toBe(true);
		await input(rpc, item.range.from + 2, item.range.to + 2, "");
		expect(
			await rpc.call("sync.resolveAnchor", { anchor: item.anchor }),
		).toEqual({ status: "lost" });
	} finally {
		rpc.socket.close();
		await server.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 60000);

it("requires current page records when a comment shifts lines and leaves identical page pixels", async () => {
	const dir = await mkdtemp(join(tmpdir(), "leaf-same-image-"));
	await cp("fixtures/zh-thesis", dir, { recursive: true });
	const server = await serve(dir),
		rpc = new RpcClient(server.url);
	try {
		const first = await wait(rpc, 1),
			old = page(first, 10);
		const doc = await rpc.call("doc.open", { path });
		const at = doc.text.lastIndexOf("\n", doc.text.indexOf("H22cA")) + 1;
		await input(rpc, at, at, "% line shift\n");
		const [live] = await Promise.all([
			wait(rpc, 2, true),
			expect(
				rpc.call("sync.backward", { ...old, x: 245, y: 660 }),
			).rejects.toMatchObject({ code: "sync_pending" }),
		]);
		expect(page(live, 10).hash).toBe(old.hash);
		const click = await rpc.call("sync.backward", {
			...page(live, 10),
			x: 245,
			y: 660,
		});
		expect(click.target).toMatchObject({ path, line: 29, version: 1 });
		await expect(
			rpc.call("sync.resolveSelection", { ...page(live, 10), rect }),
		).rejects.toMatchObject({ code: "sync_pending" });
	} finally {
		rpc.socket.close();
		await server.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 60000);
