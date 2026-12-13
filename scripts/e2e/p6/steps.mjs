import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { go } from "../browser.mjs";
export const path = "sections/study1.tex";
export const button = (page, name) =>
	page.getByRole("button", { name, exact: true });
export const click = (page, name) => button(page, name).click();
export const shot = (page, name) =>
	page.screenshot({ path: `out/r/p6/${name}.png`, scale: "css" });
export const text = (root, side) =>
	readFile(join(root, side === "zh" ? ".leaf/zh" : "", path), "utf8");
export const pane = (side) => (side === "zh" ? ".shadow" : ".original");
export const line = (page, side, needle) =>
	page
		.locator(`${pane(side)} .cm-line`)
		.filter({ hasText: needle })
		.first();
export async function wait(check) {
	const start = Date.now();
	while (Date.now() - start < 10000) {
		const value = await check();
		if (value) return value;
		await pause(40);
	}
	throw Error(`condition timed out: ${String(check)}`);
}
export async function select({ root, page }, side, before) {
	const source = await text(root, side);
	assert.ok(source.includes(before), before);
	await page.locator(`${pane(side)} .cm-content`).focus();
	await go(page, source, before, before);
	await page.keyboard.down("Shift");
	for (const _ of before) await page.keyboard.press("ArrowRight");
	await page.keyboard.up("Shift");
	const selected = await page.evaluate(() => getSelection().toString());
	assert.equal(selected.replaceAll("\n", ""), before.replaceAll("\n", ""));
}
export async function edit(ctx, side, before, after) {
	const { page } = ctx;
	await select(ctx, side, before);
	if (after) await page.keyboard.insertText(after);
	else await page.keyboard.press("Backspace");
	return performance.now();
}
export async function updated(ctx, needle, side = "en") {
	await line(ctx.page, side, needle).waitFor();
	await wait(async () => (await text(ctx.root, side)).includes(needle));
}
export const openStudy = async (page) => {
	await page.locator(`[data-file="${path}"]`).click();
	await line(page, "zh", "较弱").waitFor();
	if (!(await page.locator(".bilingual").evaluate((e) => e.open)))
		await page.locator(".bilingual>summary").click();
};
export function observe(page, ctx) {
	page.on("pageerror", (err) => ctx.errors.push(err.message));
	page.on("dialog", (d) => d.accept());
	page.on("websocket", (ws) =>
		ws.on("framereceived", ({ payload }) => {
			const { method, params } = JSON.parse(payload);
			if (method === "preview.frame") ctx.frame = params;
			if (method === "bilingual.progress") ctx.progress = params;
			if (method === "bilingual.changed" && params.path === path)
				ctx.status = params;
			if (
				method !== "patch.changed" ||
				params.item.patch.origin !== "translator"
			)
				return;
			const p = params.item.patch;
			ctx.result.patches[p.id] ??= { step: ctx.step, review: false };
			const stats = ctx.result.patches[p.id];
			stats.review ||= p.status === "proposed";
			stats.state = p.status;
			if (p.structure) stats.structure = p.structure;
		}),
	);
}
export function refreshed(ctx, revision) {
	return wait(
		() =>
			ctx.frame.revision > revision &&
			ctx.frame.stage === "converged" &&
			ctx.frame.revision,
	);
}
export async function scroll(page, side, delta) {
	const el = page.locator(`${pane(side)} .cm-scroller`);
	await el.hover();
	await page.mouse.wheel(0, delta);
	await pause(350);
	return page
		.locator(".editor .cm-scroller")
		.evaluateAll((els) => els.map((e) => e.scrollTop));
}
export async function linked(page) {
	const down = await scroll(page, "zh", 390);
	assert.ok(down.every((n) => n > 0));
	await shot(page, "01-linked");
	await pause(350);
	const stable = await page
		.locator(".editor .cm-scroller")
		.evaluateAll((els) => els.map((e) => e.scrollTop));
	assert.deepEqual(down, stable);
	const up = await scroll(page, "en", -210);
	assert.ok(up.every((n, i) => n < down[i]));
	await scroll(page, "en", -10000);
	return { down, stable, up };
}
