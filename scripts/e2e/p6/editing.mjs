import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import {
	initial,
	translated,
} from "../../../packages/server/src/fakeTranslation.ts";
import {
	button,
	click,
	edit,
	line,
	refreshed,
	scroll,
	shot,
	text,
	updated,
	wait,
} from "./steps.mjs";

export async function protectedEdit(ctx) {
	ctx.step = 3;
	const { page, root } = ctx;
	const before = await text(root, "en"),
		revision = ctx.frame.revision;
	await scroll(page, "zh", 420);
	await edit(ctx, "zh", "简单", "基本");
	await refreshed(ctx, revision);
	const en = await text(root, "en");
	assert.equal(en, before.replace("simple model", "basic model"));
	for (const token of [
		"\\cite{notes}",
		"$E=0$",
		"\\ref{eq:excess}",
		"\\label{eq:excess}",
	])
		assert.ok(en.includes(token));
	await shot(page, "03-protected");
	await scroll(page, "en", -10000);
}
export async function glossary(ctx) {
	ctx.step = 4;
	const { page, root, result } = ctx;
	const before = result.requests.length;
	await page.getByText("术语表", { exact: true }).click();
	await click(page, "添加术语");
	await page.getByLabel("中文术语").fill("参考脉冲");
	await page.getByLabel("英文译法").fill("reference pulse");
	await click(page, "保存术语");
	await page.getByText("术语表 · 已保存").waitFor();
	await pause(550);
	assert.equal(result.requests.length, before);
	await edit(ctx, "zh", "清晰的参考脉冲", "短参考脉冲");
	await updated(ctx, "brief reference pulse");
	assert.match(await text(root, "en"), /brief reference pulse/);
	await shot(page, "04-glossary");
	await page
		.locator(".bilingual summary")
		.filter({ hasText: "术语表" })
		.click();
}
export async function reverse(ctx) {
	ctx.step = 5;
	const { page, root } = ctx;
	const before = await text(root, "zh");
	const count = ctx.result.requests.length;
	await edit(ctx, "en", "Two recorders", "Three recorders");
	await page.locator(".block-menu.pair-zh-stale").waitFor();
	await shot(page, "05-stale");

	await updated(ctx, "三台录音机", "zh");
	assert.equal(await text(root, "zh"), before.replace("两台", "三台"));
	assert.match(await text(root, "en"), /Three recorders/);
	await shot(page, "05-reverse");
	await pause(650);
	assert.equal(ctx.result.requests.length - count, 1);
}

async function rejected(ctx, name) {
	const { page, root } = ctx;
	await button(page, "拒绝").waitFor();
	const before = await text(root, "en");
	await shot(page, name);
	await click(page, "拒绝");
	await button(page, "拒绝").waitFor({ state: "hidden" });
	assert.equal(await text(root, "en"), before);
	return before;
}
export async function conflict(ctx) {
	ctx.step = 6;
	const { page, root } = ctx;
	await edit(ctx, "en", "candidate peaks", "possible peaks");
	await wait(async () => (await text(root, "en")).includes("possible peaks"));
	await edit(ctx, "zh", "微弱", "微小");
	await page.locator(".block-menu.pair-conflict").waitFor();
	const before = await rejected(ctx, "06-conflict");
	assert.ok(
		before.includes("possible peaks") && before.includes("travels farther"),
	);
	await page.locator(".block-menu.pair-conflict").waitFor();
	await click(page, "重新翻译");
	await click(page, "接受");
	await updated(ctx, "travels further");
	assert.equal(
		await text(root, "en"),
		before.replace("travels farther", "travels further"),
	);
	await shot(page, "06-accepted");
}
export async function pinned(ctx) {
	ctx.step = 7;
	const { page, root } = ctx;
	await line(page, "zh", "保持两个接收器").click();
	await click(page, "锁定");
	await button(page, "解锁").waitFor();
	await edit(ctx, "en", "two orientations", "three orientations");
	await updated(ctx, "三个方向", "zh");
	await button(page, "解锁").waitFor();
	await edit(ctx, "zh", "保持两个接收器固定", "保持两个接收器静止");
	const before = await rejected(ctx, "07-pinned");
	assert.match(before, /receivers fixed/);
	await click(page, "解锁");
	await pause(600);
	assert.equal(await text(root, "en"), before);
	await click(page, "重新翻译");
	await updated(ctx, "receivers stationary");
	await page.locator(".block-menu.pair-synced").waitFor();
	await click(page, "锁定");
	await button(page, "解锁").waitFor();
}
export async function structural(ctx) {
	ctx.step = 11;
	const { page, root, result } = ctx;
	const before = await text(root, "en"),
		revision = ctx.frame.revision;
	const phrase = "两台录音机同时开始记录。";
	await edit(ctx, "zh", initial, `${initial}\n\n${phrase}`);
	await updated(ctx, translated);
	const added = await refreshed(ctx, revision);
	const after = await text(root, "en");
	assert.equal(after.replace(`${translated}\n\n`, ""), before);
	const highlight = (
		await page.locator(".original .translated-word").allTextContents()
	).join("");
	assert.equal(highlight, translated);
	await shot(page, "11-insert");
	await edit(ctx, "zh", phrase, "");
	await click(page, "定位删除 · 待审阅");
	await button(page, "接受").waitFor();
	assert.equal(await text(root, "en"), after);
	await shot(page, "11-review");
	await click(page, "接受");
	const removed = await refreshed(ctx, added);
	assert.equal((await text(root, "en")).replace(/\n{3,}/g, "\n\n"), before);
	result.structure = { revision, added, removed, highlight };
	await shot(page, "11-deleted");
}
