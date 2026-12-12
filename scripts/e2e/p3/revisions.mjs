import assert from "node:assert/strict";
import { RpcClient } from "../../../packages/protocol/src/index.ts";
import { go, selectFile, setText, visible } from "../browser.mjs";
import { chapter } from "../session.mjs";
import {
	caret,
	flash,
	frame,
	geometry,
	notice,
	ready,
	region,
	shot,
	tap,
} from "./ui.mjs";

export async function gates(page) {
	const g = new Gate();
	await page.routeWebSocket("**/rpc?*", (client) => g.connect(client));
	return g;
}
class Gate {
	freeze = false;
	frames = [];
	delay = false;
	pending = new Set();
	reply = null;
	connect(client) {
		const server = client.connectToServer();
		client.onMessage((raw) => {
			const m = JSON.parse(raw);
			if (this.delay && m.method === "sync.resolveSelection") {
				this.pending.add(m.id);
				this.delay = false;
			}
			server.send(raw);
		});
		server.onMessage((raw) => {
			const m = JSON.parse(raw),
				send = () => client.send(raw);
			if (this.freeze && m.method === "preview.frame") this.frames.push(send);
			else if (this.pending.delete(m.id))
				this.reply = {
					send,
					id: m.id,
					quote: m.result?.items[0]?.anchor.quote,
				};
			else send();
		});
	}
	hold() {
		this.freeze = true;
	}
	resume() {
		this.freeze = false;
		for (const f of this.frames.splice(0)) f();
	}
	delaySelection() {
		this.delay = true;
	}
	release() {
		const r = this.reply;
		assert.ok(r);
		r.send();
		this.reply = null;
		return { id: r.id, quote: r.quote };
	}
}
const half = region("zh-02"),
	retry = "预览更新中，请在新页面上重试",
	wait = "正在等待预览定位…";
async function inputAt(page, source) {
	await selectFile(page, chapter);
	await go(page, source, "H22cA", "值得调整仪器");
	await visible(page, 10);
}
async function pointBefore(page, rpc) {
	const f = await frame(page),
		path = "sections/study1.tex";
	const { text } = await rpc.call("doc.open", { path });
	const from = text.indexOf("H04cA");
	const hits = await rpc.call("sync.forward", {
		revision: f.revision,
		seq: f.seq,
		path,
		version: 0,
		range: { from, to: from },
	});
	const h = hits.hits.find((h) => h.page === 3 && h.rect.width > 100);
	assert.ok(h);
	return {
		page: 3,
		rect: { x: 245, y: h.rect.y + h.rect.height / 2, width: 0, height: 0 },
	};
}
async function staleAndLive(page, source, gate) {
	await inputAt(page, source);
	const point = await geometry(page, half),
		old = await frame(page);
	gate.hold();
	await page.keyboard.insertText("\n仍");
	await tap(page, point);
	await notice(page, retry);
	await caret(page, chapter, 29);
	await shot(page, "07-old-page");
	gate.resume();
	await page.waitForFunction((id) => {
		const f = syncTrace.frames.at(-1);
		return (
			f?.revision === id && f.pages[9].hash === document.images[9]?.dataset.hash
		);
	}, old.revision + 1);
	await tap(page, await geometry(page, half));
	await caret(page, chapter, 29);
	await page.waitForFunction(
		() => syncTrace.replies.at(-1)?.result?.target?.line === 29,
	);
	const f = await frame(page);
	assert.equal(f.stage, "live");
	return { old: old.revision, new: f.revision, line: 29, stage: f.stage };
}
async function retained(page, prefix) {
	await page.locator(".cm-content").focus();
	await page.keyboard.press("End");
	await page.keyboard.insertText("仍");
	await tap(page, await geometry(page, prefix));
	await caret(page, "sections/study1.tex", 36);
	const f = await frame(page);
	assert.equal(f.stage, "live");
	await shot(page, "07-retained-prefix");
	return { page: 3, path: "sections/study1.tex", line: 36, stage: f.stage };
}
async function shortcuts(page, source, gate) {
	await selectFile(page, chapter);
	await go(page, source, "H22bA", "高于参考尺");
	await visible(page, 10);
	const id = (await frame(page)).revision;
	await page.evaluate(() => {
		window.flashCount = 0;
		document.addEventListener("animationstart", (e) => {
			if (e.animationName === "leaf-flash") window.flashCount++;
		});
	});
	gate.hold();
	await page.keyboard.insertText("仍");
	await page.keyboard.press("Alt+Enter");
	await notice(page, wait);
	gate.resume();
	await flash(page, 10);
	await shot(page, "07-automatic");
	await ready(page, id + 1);
	await page.locator(".pdf-flash").waitFor({ state: "detached" });
	gate.hold();
	await page.keyboard.insertText("仍");
	await page.keyboard.press("Alt+Enter");
	await notice(page, wait);
	await page.keyboard.insertText("可");
	gate.resume();
	await ready(page, id + 3);
	assert.equal(await page.locator(".pdf-flash").count(), 0);
	assert.equal(await page.evaluate(() => window.flashCount), 1);
	return { automatic: true, canceled: true };
}
export async function revisions(page, source, gate) {
	const rpc = new RpcClient(new URL(page.url()));
	try {
		const prefix = await pointBefore(page, rpc);
		const stale = await staleAndLive(page, source, gate);
		const before = await retained(page, prefix);
		const actions = await shortcuts(page, source, gate);
		await page.keyboard.insertText("\\begin{quote}");
		await page.waitForFunction(
			() => syncTrace.frames.at(-1)?.syncState === "unavailable",
		);
		await tap(page, await geometry(page, half));
		await notice(page, "当前排版无法定位");
		await shot(page, "07-syntax-error");
		const id = (await frame(page)).revision;
		await setText(page, source);
		await ready(page, id + 1);
		return { stale, prefix: before, ...actions, syntax: "当前排版无法定位" };
	} finally {
		rpc.socket.close();
		gate.resume();
	}
}
