import assert from "node:assert/strict";
import { go, selectFile, setText, visible } from "../browser.mjs";
import { chapter } from "../session.mjs";
import { highlights } from "./highlights.mjs";
import {
	boxMode,
	caret,
	drag,
	flash,
	frame,
	geometry,
	inspect,
	notice,
	quotes,
	ready,
	region,
	selection,
	session,
	shot,
	tap,
} from "./ui.mjs";

const half = region("zh-02"),
	word = half.expected[0].quote;
export async function jump(page, r = half) {
	const { path, line } = r.expected[0];
	await selectFile(page, "main.tex");
	await page.locator(".pdf-flash").first().waitFor({ state: "detached" });
	await tap(page, await geometry(page, r));
	await caret(page, path, line);
	await visible(page, 1);
	await page.keyboard.press("Alt+Enter");
	const box = await flash(page, r.page);
	if (r.id === half.id) assert.ok(box.pdfHeight > 80);
	return { path, line, page: r.page, flash: box };
}
export async function density(browser, url, scale) {
	const s = await session(browser, url, scale);
	try {
		const p = s.page,
			results = [];
		const blocks = scale === 2 ? await highlights(p, url) : undefined;
		for (const id of ["en-02", "en-03"])
			results.push(await jump(p, region(id)));
		const cdp = await p.context().newCDPSession(p);
		await cdp.send("Emulation.setPageScaleFactor", { pageScaleFactor: 1.25 });
		const zoom = await p.evaluate(() => visualViewport.scale);
		assert.equal(zoom, 1.25);
		// The first two rows of the right-column paragraph leave a 646.6–649.7 pt gap.
		const gap = { x: 420, y: 648, width: 0, height: 0 };
		results.push(await jump(p, { ...region("en-03"), rect: gap }));
		await shot(p, `01-en-${scale}x`);
		return { scale, zoom, gap, results, blocks };
	} finally {
		await s.close();
	}
}
async function selected(page, id) {
	const r = region(id);
	await drag(page, r);
	await inspect(page);
	await page.waitForFunction(
		(e) =>
			document
				.querySelector(".inspector article button")
				?.textContent.startsWith(`${e.path} · ${e.line}–`),
		r.expected[0],
	);
	const actual = await quotes(
		page,
		r.expected.map((e) =>
			e.kind === "environment" && ["zh-11", "zh-12"].includes(id)
				? "整块定位"
				: e.quote,
		),
	);
	for (const [i, e] of r.expected.entries())
		assert.ok(actual[i].pathLine.startsWith(e.path));
	return actual;
}
export async function halfSentence(page) {
	await boxMode(page);
	const [pdf] = await selected(page, "zh-02");
	await selection(page, word);
	await shot(page, "02-pdf-selection");
	return { pdf };
}
export async function adjacent(page) {
	const items = await selected(page, "zh-08");
	await shot(page, "03-adjacent");
	await drag(page, { page: 4, rect: { x: 8, y: 8, width: 14, height: 12 } });
	await notice(page, "框内没有可定位内容");
	assert.equal(await page.locator(".inspector article").count(), 0);
	return { items, blank: [] };
}
async function openCrop(page, id) {
	const link = page.getByRole("link", { name: "打开框选截图" });
	const [popup] = await Promise.all([page.waitForEvent("popup"), link.click()]);
	try {
		await popup.waitForFunction(() => document.images[0]?.naturalWidth > 0);
		await shot(popup, `04-${id}-crop`);
	} finally {
		await popup.close();
	}
	const response = await page.request.get(await link.getAttribute("href"));
	assert.equal(response.status(), 200);
	const bytes = await response.body();
	assert.equal(bytes.subarray(1, 4).toString(), "PNG");
	return {
		bytes: bytes.length,
		width: bytes.readUInt32BE(16),
		height: bytes.readUInt32BE(20),
	};
}
export async function pictures(page) {
	const result = [];
	for (const id of ["zh-11", "zh-12", "zh-13"]) {
		const items = await selected(page, id);
		let snapshot;
		if (id !== "zh-13") {
			await selection(page, region(id).expected[0].quote);
			assert.equal(items[0].confidence, "置信度 100%");
			snapshot = await openCrop(page, id);
		}
		await shot(page, `04-${id}`);
		result.push({ id, items, snapshot });
	}
	return result;
}
async function save(page) {
	await page.getByRole("button", { name: "保存锚点 1", exact: true }).click();
	await notice(page, "锚点已保存");
}
async function resolve(page) {
	await page.getByRole("button", { name: "重新解析", exact: true }).click();
	await notice(page, "已重新定位");
	await selection(page, word);
}
export async function afterEdits(page, source) {
	await selected(page, "zh-02");
	await save(page);
	await page.locator(".cm-content").focus();
	await go(page, source, "H22cA", "\\texttt");
	for (const text of ["第一段。", "第二段。", "第三段。"]) {
		await page.keyboard.insertText(text);
		await page.keyboard.press("Enter");
		await page.keyboard.press("Enter");
	}
	await resolve(page);
	const [shifted] = await quotes(page, [word]);
	assert.ok(shifted.pathLine.includes("34–34"));
	await shot(page, "05-three-paragraphs");
	await page.keyboard.press("Backspace");
	await page.getByRole("button", { name: "重新解析" }).click();
	await notice(page, "锚点已丢失");
	await shot(page, "05-lost");
	return { shifted, lost: true };
}
export async function split(page, source) {
	const id = (await frame(page)).revision;
	await setText(page, source);
	await ready(page, id + 1);
	const [original] = await selected(page, "zh-02");
	await save(page);
	await page.locator(".cm-content").focus();
	await go(page, source, "H22cA", word);
	const before = (await frame(page)).revision;
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await resolve(page);
	await ready(page, before + 1);
	const item = await splitParagraph(page, original.id);
	await shot(page, "06-split");
	return item;
}
async function splitParagraph(page, originalId) {
	await boxMode(page);
	await drag(page, {
		page: 10,
		rect: { x: 97.6, y: 671.24, width: 71.8, height: 14.19 },
	});
	if (originalId)
		await page
			.locator(`article[data-block="${originalId}"]`)
			.waitFor({ state: "detached" });
	const [item] = await quotes(page, [word]);
	assert.ok(item.pathLine.startsWith(`${chapter} · 30–30`));
	await selection(page, word);
	return item;
}
export async function coldBlock(page, previous) {
	const item = await splitParagraph(page);
	assert.equal(item.id, previous.id);
	await shot(page, "06-reopened");
	return item;
}
