import { once } from "node:events";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChangeSet } from "@codemirror/state";
import { filePath, type PreviewFrame, RpcClient, update } from "@leaf/protocol";
import { expect, it } from "vitest";
import { WebSocket } from "ws";
import { serve } from "./index.ts";

async function waitFrame(rpc: RpcClient, after: number) {
	const signal = AbortSignal.timeout(30000);
	return new Promise<PreviewFrame>((resolve, reject) => {
		const off = rpc.on("preview.frame", (frame) => {
			if (frame.revision > after) {
				off();
				resolve(frame);
			}
		});
		signal.addEventListener(
			"abort",
			() => {
				off();
				reject(signal.reason);
			},
			{ once: true },
		);
	});
}
it("opens a paper, compiles it and serves a changed page over authenticated RPC", async () => {
	const dir = await mkdtemp(join(tmpdir(), "leaf-server-"));
	await cp("fixtures/zh-thesis", dir, { recursive: true });
	const server = await serve(dir),
		rpc = new RpcClient(server.url);
	try {
		const info = await rpc.call("project.open", { root: "." });
		expect(info.mainFile).toBe("main.tex");
		const first =
			(await rpc.call("preview.current", {})) ?? (await waitFrame(rpc, 0));
		expect(first.pages).toHaveLength(20);
		const next = waitFrame(rpc, first.revision);
		await editChapter(rpc);
		const frame = await next;
		expect(frame.diagnostics).toEqual([]);
		expect(
			frame.pages
				.filter((p, i) => p.hash !== first.pages[i]?.hash)
				.map((p) => p.index),
		).toEqual([10]);
		await assertPng(rpc, frame);
		expect((await fetch(server.url.origin)).status).toBe(403);
		const ws = new WebSocket(`${server.url.origin.replace("http", "ws")}/rpc`);
		const [, response] = await once(ws, "unexpected-response", {
			signal: AbortSignal.timeout(3000),
		});
		expect(response.statusCode).toBe(403);
		ws.on("error", () => {});
		ws.terminate();
	} finally {
		rpc.socket.close();
		server.close();
		await rm(dir, { recursive: true });
	}
}, 60000);

async function editChapter(rpc: RpcClient) {
	const path = filePath.parse("sections/study4.tex");
	const doc = await rpc.call("doc.open", { path });
	const from = doc.text.indexOf("值得调整仪器", doc.text.indexOf("H22cA"));
	expect(from).toBeGreaterThan(0);
	const edit = ChangeSet.of(
		{ from, to: from + 2, insert: "需要" },
		doc.text.length,
	);
	expect(
		await rpc.call("doc.push", {
			path,
			version: doc.version,
			updates: [
				update.parse({ clientID: "integration", changes: edit.toJSON() }),
			],
		}),
	).toEqual({ accepted: true });
}

async function assertPng(rpc: RpcClient, frame: PreviewFrame) {
	const page = frame.pages[9];
	if (!page) throw Error("Missing page");
	const png = await fetch(rpc.pageUrl(page.hash, 1.5));
	expect(png.headers.get("content-type")).toBe("image/png");
	expect(new Uint8Array(await png.arrayBuffer()).slice(1, 4)).toEqual(
		new Uint8Array([80, 78, 71]),
	);
}
