import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { go, selectFile } from "../browser.mjs";
import { chapter } from "../session.mjs";
import {
	boxMode,
	drag,
	frame,
	notice,
	quotes,
	ready,
	region,
	selection,
	shot,
} from "./ui.mjs";

const moved = {
	page: 11,
	rect: { x: 73.7, y: 73.96, width: 84.69, height: 14.99 },
};
async function insertAcross(page, source) {
	const e = JSON.parse(
		(await readFile("fixtures/edits/page10-cross-insert.jsonl", "utf8")).trim(),
	);
	await selectFile(page, chapter);
	await go(page, source, "H22cA", "值得调整仪器");
	for (const _ of "值得调整仪器") await page.keyboard.press("ArrowRight");
	await boxMode(page);
	await page.locator(".cm-content").focus();
	const base = (await frame(page)).revision;
	await page.keyboard.insertText(e.after.slice(e.before.length));
	await page.waitForFunction(
		(n) =>
			syncTrace.frames.at(-1)?.revision > n &&
			syncTrace.frames.at(-1)?.stage === "live",
		base,
	);
	await drag(page, {
		page: 10,
		rect: { x: 74, y: 743, width: 84, height: 14 },
	});
	await notice(page, "预览更新中，请在新页面上重试");
	assert.equal(await page.locator(".inspector article").count(), 0);
	await shot(page, "08-pending");
	await ready(page, base + 1);
}
export async function crossing(page, source, gate) {
	await insertAcross(page, source);
	gate.delaySelection();
	await drag(page, region("zh-01"));
	await drag(page, moved);
	const q = "保留方向未决的",
		items = await quotes(page, [q]);
	await selection(page, q);
	assert.ok(items[0].pathLine.startsWith(`${chapter} · 28–28`));
	const released = gate.release();
	assert.equal(released.quote, region("zh-01").expected[0].quote);
	await page.waitForFunction(
		(id) => syncTrace.replies.some((r) => r.id === id),
		released.id,
	);
	assert.deepEqual(await quotes(page, [q]), items);
	await selection(page, q);
	await shot(page, "08-moved");
	return {
		pending: true,
		source: chapter,
		page: 11,
		rect: moved.rect,
		items,
		lateReplyIgnored: true,
	};
}
