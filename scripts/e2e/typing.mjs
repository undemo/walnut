import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import {
	go,
	hashes,
	livePaint,
	revision,
	selectFile,
	settle,
	visible,
} from "./browser.mjs";
import { chapter, screenshot } from "./session.mjs";

const sentence = "连续观测河岸水位记录每次变化同时核对测量仪器以便比较潮位偏差";
async function press(page, text, remove) {
	for (let i = 0; i < remove; i++) await page.keyboard.press("Shift+ArrowLeft");
	if (text) await page.keyboard.insertText(text);
	else await page.keyboard.press("Backspace");
}
async function timed(page, text, remove, targets = [10]) {
	const before = await hashes(page),
		id = (await revision(page)) + 1;
	await press(page, text, remove);
	const paints = await Promise.all(
		targets.map((n) => livePaint(page, id, n, before[n - 1])),
	);
	const input = await page.evaluate(() => trace.inputs.at(-1));
	return { id, ms: Math.max(...paints.map((p) => p.time)) - input, paints };
}
async function burst(page) {
	const base = await revision(page),
		offset = await page.evaluate(() => trace.inputs.length);
	const start = performance.now();
	for (const [i, c] of [...sentence].entries()) {
		await press(page, c, 0);
		await pause(Math.max(0, start + (i + 1) * 80 - performance.now()));
	}
	await settle(page, base + 30);
	return page.evaluate(
		({ base, offset }) =>
			Array.from({ length: 30 }, (_, i) => {
				const id = base + i + 1,
					stamp = trace.inputs[offset + i];
				const previous = trace.frames.findLast((f) => f.revision < id).pages[9]
					.hash;
				const frame = trace.frames.find(
					(f) =>
						f.revision === id &&
						f.stage === "live" &&
						f.pages[9].hash !== previous,
				);
				const paint = trace.paints.find(
					(p) =>
						p.page === 10 && p.hash === frame?.pages[9].hash && p.time > stamp,
				);
				return { id, ms: paint ? paint.time - stamp : null };
			}),
		{ base, offset },
	);
}
async function crossing(page, source, capture) {
	const edit = JSON.parse(
		(await readFile("fixtures/edits/page10-cross-insert.jsonl", "utf8")).split(
			"\n",
		)[0],
	);
	const extra = edit.after.slice(edit.before.length);
	await go(page, source, "H22cA", "值得调整仪器");
	for (const _ of "值得调整仪器") await page.keyboard.press("ArrowRight");
	await page.locator('[data-sheet="10"]').evaluate((el) => {
		const box = el.parentElement;
		box.scrollTop +=
			el.getBoundingClientRect().bottom -
			box.getBoundingClientRect().top -
			box.clientHeight * 0.65;
	});
	const before = await hashes(page);
	const samples = [];
	for (let i = 0; i < 22; i++) {
		const add = i % 2 === 0;
		const row = await timed(
			page,
			add ? extra : "",
			add ? 0 : extra.length,
			[10, 11],
		);
		if (i >= 2) samples.push(row);
		if (i === 2) await capture(page, "03-cross");
	}
	await settle(page, samples.at(-1).id);
	assert.deepEqual(await hashes(page), before);
	return samples;
}
async function watchSheets(page) {
	await page.evaluate(() =>
		new MutationObserver((records) => {
			for (const r of records)
				if (r.target.matches(".sheet") && !r.target.firstChild)
					trace.empty.push(r.target.dataset.sheet);
		}).observe(document.querySelector(".pages"), {
			subtree: true,
			childList: true,
		}),
	);
}
async function firstKeys(page, source) {
	const first = await timed(page, "仍", 0);
	await settle(page, first.id);
	await settle(page, (await timed(page, "", 0)).id);
	await go(page, source, "H22bA", "高于参考尺");
	const switched = await timed(page, "略", 0);
	await settle(page, switched.id);
	await settle(page, (await timed(page, "", 0)).id);
	await go(page, source, "H22cA", "值得调整仪器");
	await page.keyboard.press("ArrowRight");
	await page.keyboard.press("ArrowRight");
	const warm = [];
	for (let i = 0; i < 22; i++) {
		const row = await timed(page, i % 2 ? "值得" : "需要", 2);
		if (i >= 2) warm.push(row);
	}
	await settle(page, warm.at(-1).id);
	return { first, switched, warm };
}
export async function typing(page, source, network, capture = screenshot) {
	await selectFile(page, chapter);
	await go(page, source, "H22cA", "值得调整仪器");
	await visible(page, 10);
	const before = await hashes(page),
		scroll = await page.locator(".pages").evaluate((el) => el.scrollTop),
		from = network.images.length;
	await watchSheets(page);
	const edits = await firstKeys(page, source);
	const keys = await burst(page);
	await page.getByText("调试记录", { exact: true }).click();
	await page.locator("footer ol li").first().waitFor();
	await capture(page, "02-typing");
	await page.getByText("调试记录", { exact: true }).click();
	await page.locator(".cm-content").focus();
	const requests = network.images
		.slice(from)
		.filter((r) => before.slice(0, 9).some((h) => r.path.includes(h)));
	assert.deepEqual(requests, []);
	assert.deepEqual((await hashes(page)).slice(0, 9), before.slice(0, 9));
	assert.equal(
		await page.locator(".pages").evaluate((el) => el.scrollTop),
		scroll,
	);
	await press(page, "", 30);
	await settle(page, keys.at(-1).id + 1);
	const cross = await crossing(page, source, capture);
	assert.deepEqual(await page.evaluate(() => trace.empty), []);
	return {
		...edits,
		keys,
		unchangedRequests: requests.length,
		scroll,
		cross,
	};
}
