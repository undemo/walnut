import { once } from "node:events";
import { cp, mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChangeSet } from "@codemirror/state";
import { Cancellation, NativeBuild } from "@leaf/native";
import { filePath, type PreviewFrame, RpcClient, update } from "@leaf/protocol";
import { expect, it } from "vitest";
import { WebSocket } from "ws";
import { serve } from "./index.ts";
import { delivery, discard } from "./services/frames.ts";

function frameHistory(rpc: RpcClient) {
	const history: PreviewFrame[] = [];
	rpc.on("preview.frame", (frame) => history.push(frame));
	return async (predicate: (f: PreviewFrame) => boolean) => {
		await expect
			.poll(() => history.some(predicate), { timeout: 25000, interval: 10 })
			.toBe(true);
		const frame = history.find(predicate);
		if (!frame) throw Error("Missing frame");
		return frame;
	};
}
async function editChapter(rpc: RpcClient, before: string, insert: string) {
	const path = filePath.parse("sections/study4.tex");
	const doc = await rpc.call("doc.open", { path });
	const from = doc.text.indexOf(`${before}调整仪器`, doc.text.indexOf("H22cA"));
	expect(from).toBeGreaterThan(0);
	const edit = ChangeSet.of(
		{ from, to: from + before.length, insert },
		doc.text.length,
	);
	expect(
		await rpc.call("doc.push", {
			path,
			version: doc.version,
			visiblePage: 10,
			updates: [
				update.parse({ clientID: "integration", changes: edit.toJSON() }),
			],
		}),
	).toEqual({ accepted: true });
}
function assertChangedPages(first: PreviewFrame, frames: PreviewFrame[]) {
	for (const frame of frames) {
		expect(frame.diagnostics).toEqual([]);
		expect(
			frame.pages
				.filter((p, i) => p.hash !== first.pages[i]?.hash)
				.map((p) => p.index),
		).toEqual([10]);
	}
}
async function assertPng(rpc: RpcClient, frame: PreviewFrame) {
	const page = frame.pages[9];
	if (!page) throw Error("Missing page");
	const png = await fetch(rpc.pageUrl(page.hash, 1));
	expect(png.headers.get("content-type")).toBe("image/png");
	expect(new Uint8Array(await png.arrayBuffer()).slice(1, 4)).toEqual(
		new Uint8Array([80, 78, 71]),
	);
}
async function assertAccess(url: URL) {
	expect((await fetch(url.origin)).status).toBe(403);
	const ws = new WebSocket(`${url.origin.replace("http", "ws")}/rpc`);
	const [, response] = await once(ws, "unexpected-response", {
		signal: AbortSignal.timeout(3000),
	});
	expect(response.statusCode).toBe(403);
	ws.on("error", () => {});
	ws.terminate();
}
async function killLiveChild() {
	const tasks = await readdir("/proc/self/task");
	const children = new Set(
		(
			await Promise.all(
				tasks.map((t) =>
					readFile(`/proc/self/task/${t}/children`, "utf8").catch(() => ""),
				),
			)
		)
			.join(" ")
			.trim()
			.split(/\s+/),
	);
	const matches = [];
	for (const pid of children) {
		if (
			(await readFile(`/proc/${pid}/comm`, "utf8").catch(() => "")).trim() ===
			"texpresso"
		)
			matches.push(Number(pid));
	}
	expect(matches).toHaveLength(1);
	const [pid] = matches;
	if (pid === undefined) throw Error("Missing Live2 child");
	process.kill(pid, "SIGKILL");
}
async function assertOracle(root: string, fallback: PreviewFrame) {
	const build = await NativeBuild.run(
		root,
		fallback.revision,
		72,
		true,
		new Cancellation(),
	);
	const packet = build.frame();
	try {
		const oracle = delivery.parse(packet.data);
		if (oracle.kind !== "frame") throw Error("Expected complete oracle PDF");
		expect(oracle.frame.pages).toEqual(fallback.pages);
		expect(fallback.pages).toHaveLength(20);
	} finally {
		discard(packet);
	}
}
async function latestFallback(
	rpc: RpcClient,
	wait: ReturnType<typeof frameHistory>,
	last: PreviewFrame,
	root: string,
) {
	const obsolete: PreviewFrame[] = [];
	const off = rpc.on("preview.frame", (f) => {
		if (f.revision === last.revision + 1 && f.stage === "converged")
			obsolete.push(f);
	});
	await new Promise((resolve) => setTimeout(resolve, 100));
	await killLiveChild();
	await editChapter(rpc, "需要", "值得");
	await new Promise((resolve) => setTimeout(resolve, 80));
	await editChapter(rpc, "值得", "务必");
	const fallback = await wait(
		(f) => f.revision === last.revision + 2 && f.stage === "converged",
	);
	off();
	expect(obsolete).toEqual([]);
	expect(fallback.diagnostics).toEqual([]);
	expect(fallback.pages[0]?.hash).not.toBe(last.pages[0]?.hash);
	await assertOracle(root, fallback);
	return fallback;
}
async function crashRecovery(
	rpc: RpcClient,
	wait: ReturnType<typeof frameHistory>,
	last: PreviewFrame,
	root: string,
) {
	const fallback = await latestFallback(rpc, wait, last, root);
	await assertPng(rpc, fallback);
	expect((await rpc.pdf(fallback.revision)).size).toBeGreaterThan(1000);
	await editChapter(rpc, "务必", "需要");
	const recovered = await wait(
		(f) =>
			f.revision > fallback.revision &&
			f.stage === "live" &&
			f.pages[9]?.hash === last.pages[9]?.hash,
	);
	expect(recovered.pages).toHaveLength(20);
	const stable = await wait(
		(f) => f.revision === recovered.revision && f.syncState === "ready",
	);
	await new Promise((resolve) => setTimeout(resolve, 100));
	await killLiveChild();
	const idle = await wait(
		(f) =>
			f.revision === stable.revision &&
			f.stage === "converged" &&
			f.seq > stable.seq,
	);
	expect(idle.pages[0]?.hash).toBe(fallback.pages[0]?.hash);
	expect(idle.diagnostics).toEqual([]);
}
it("publishes page ten, converges the same revision and recovers the latest edit after a child crash", async () => {
	const dir = await mkdtemp(join(tmpdir(), "leaf-server-"));
	await cp("fixtures/zh-thesis", dir, { recursive: true });
	const server = await serve(dir),
		rpc = new RpcClient(server.url),
		wait = frameHistory(rpc);
	try {
		expect((await rpc.call("project.open", { root: "." })).mainFile).toBe(
			"main.tex",
		);
		const first = await wait((f) => f.stage === "converged");
		expect(first.pages).toHaveLength(20);
		const pdf = await rpc.pdf(first.revision);
		expect(pdf.type).toBe("application/pdf");
		expect(await pdf.slice(0, 5).text()).toBe("%PDF-");
		expect((await fetch(new URL("/pdf", server.url))).status).toBe(403);
		await editChapter(rpc, "值得", "需要");
		await expect(rpc.pdf(first.revision)).rejects.toThrow("预览已更新");
		const live = await wait(
			(f) =>
				f.revision > first.revision &&
				f.stage === "live" &&
				f.pages[9]?.hash !== first.pages[9]?.hash,
		);
		const converged = await wait(
			(f) => f.revision === live.revision && f.syncState === "ready",
		);
		expect(converged.seq).toBeGreaterThan(live.seq);
		assertChangedPages(first, [live, converged]);
		expect(await rpc.call("preview.current", {})).toEqual(converged);
		await assertPng(rpc, converged);
		await crashRecovery(rpc, wait, converged, dir);
		await assertAccess(server.url);
	} finally {
		rpc.socket.close();
		server.close();
		await rm(dir, { recursive: true });
	}
}, 90000);

type TimedFrame = { frame: PreviewFrame; at: number };
function recoveredFrames(
	frames: TimedFrame[],
	killed: number,
	initial: PreviewFrame,
) {
	const prior = new Set(
		frames.filter((f) => f.at < killed).map((f) => f.frame.pages[9]?.hash),
	);
	const changed = frames.filter(
		({ frame, at }) =>
			at >= killed &&
			frame.stage === "live" &&
			frame.revision > initial.revision + 8 &&
			!prior.has(frame.pages[9]?.hash),
	);
	expect(new Set(changed.map((f) => f.frame.revision)).size).toBeGreaterThan(
		20,
	);
	expect(changed.at(-1)?.frame.revision).toBeGreaterThan(initial.revision + 45);
	const first = changed[0];
	if (!first) throw Error("Continuous typing did not recover");
	return {
		recoveryMs: first.at - killed,
		recoveredRevision: first.frame.revision,
		finalRevision: initial.revision + 50,
	};
}

async function typeThroughCrash(rpc: RpcClient, initial: PreviewFrame) {
	const frames: TimedFrame[] = [];
	const off = rpc.on("preview.frame", (frame) =>
		frames.push({ frame, at: performance.now() }),
	);
	let killed = 0;
	try {
		const start = performance.now();
		for (let i = 0; i < 50; i++) {
			if (i === 8) {
				await killLiveChild();
				killed = performance.now();
			}
			await editChapter(rpc, "值得", "仍值得");
			await new Promise((resolve) =>
				setTimeout(
					resolve,
					Math.max(0, start + (i + 1) * 80 - performance.now()),
				),
			);
		}
		return recoveredFrames(frames, killed, initial);
	} finally {
		off();
	}
}

it("rebuilds Live while the client continues typing without an idle interval", async () => {
	const dir = await mkdtemp(join(tmpdir(), "leaf-crash-burst-"));
	await cp("fixtures/zh-thesis", dir, { recursive: true });
	const start = performance.now(),
		server = await serve(dir),
		rpc = new RpcClient(server.url);
	const cold = { page10: 0, full: 0 };
	rpc.on("preview.frame", (f) => {
		if (f.stage !== "live") return;
		if (f.pages[9]) cold.page10 ||= performance.now() - start;
		if (f.pages.length === 20) cold.full ||= performance.now() - start;
	});
	try {
		const ready = await frameHistory(rpc)((f) => f.stage === "converged");
		const result = await typeThroughCrash(rpc, ready);
		console.info(
			JSON.stringify({
				measurement: "continuous-crash-recovery",
				coldMs: cold.full,
				coldPageMs: cold.page10,
				...result,
			}),
		);
		expect(cold.page10).toBeGreaterThan(0);
		expect(result.recoveryMs).toBeLessThan(cold.full);
	} finally {
		rpc.socket.close();
		await server.close();
		await rm(dir, { recursive: true, force: true });
	}
}, 30000);
