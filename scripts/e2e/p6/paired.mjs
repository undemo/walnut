import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { tab, trial } from "../p5/steps.mjs";
import {
	click,
	edit,
	line,
	path,
	refreshed,
	select,
	shot,
	text,
	updated,
} from "./steps.mjs";

export async function diagnostics(ctx) {
	const { page, frame } = ctx;
	const warnings = frame.diagnostics.filter((d) => d.severity === "warning");
	assert.ok(warnings.some((d) => d.message.includes("Underfull")));
	const group = page.locator("footer details.warning");
	assert.equal(await group.getAttribute("open"), null);
	assert.equal(await page.locator("footer details.error").count(), 0);
	await shot(page, "15-collapsed");
	await group.locator("summary").click();
	const warning = group
		.locator(".diagnostic")
		.filter({ hasText: "Underfull" })
		.first();
	await warning.waitFor();
	await shot(page, "15-expanded");
	await warning.locator(".source-link").click();
	await page.locator('.original[data-path="main.tex"]').waitFor();
	await page
		.locator(".original .cm-activeLineGutter")
		.filter({ hasText: "27" })
		.waitFor();
	await group.locator("summary").click();
	ctx.result.warnings = warnings.length;
}
async function attach(ctx, pin = false) {
	const { page } = ctx;
	const quote = (await text(ctx.root, "zh")).split("\n")[1];
	assert.ok(quote?.startsWith("两台录音机"));
	await select(ctx, "zh", quote);
	if (pin) {
		await pause(220);
		await tab(page);
		await page
			.locator(".attachments")
			.getByText(/当前选区.*中文/)
			.waitFor();
		await page.keyboard.press("Escape");
		await select(ctx, "zh", quote);
		const rect = await page.evaluate(() => {
			const { x, y } = getSelection().getRangeAt(0).getClientRects()[0];
			return { x, y };
		});
		await page.mouse.click(rect.x + 5, rect.y + 6, { button: "right" });
		await click(page, "添加到 Agent");
		await tab(page);
		await page
			.locator(".attachments")
			.getByText(/已固定.*中文/)
			.waitFor();
	} else {
		await tab(page);
		await page
			.locator(".attachments")
			.getByText(/当前选区.*中文/)
			.waitFor();
	}
}
async function propose(ctx, instruction) {
	const { page } = ctx;
	const count = await page.locator(".exchange[aria-busy=false]").count();
	await page.locator(".agent textarea").fill(instruction);
	await click(page, "发送");
	await page.locator(".exchange[aria-busy=false]").nth(count).waitFor();
	const card = page.locator('.agent-patch[data-status="proposed"]');
	await card.waitFor();

	await page.locator(".shadow .agent-mark").first().waitFor();
	await page.locator(".original .agent-mark").first().waitFor();
	await click(card, "原位试读");
	await page.locator(".shadow .trial").waitFor();
	await page.locator(".original .trial").waitFor();
	await shot(
		page,
		ctx.step === 16 ? "14-before-conflict" : `${ctx.step}-proposal`,
	);
	await page.keyboard.press("Escape");
	await tab(page);
	await card.waitFor();
	return card;
}
async function accept(ctx, instruction, en, zh) {
	const revision = ctx.frame.revision;
	const card = await propose(ctx, instruction);
	await trial(ctx.page, true, card);
	await updated(ctx, en);
	await updated(ctx, zh, "zh");
	await refreshed(ctx, revision);
	await pause(650);
	assert.equal(
		ctx.result.requests.filter((r) => [12, 13, 14].includes(r.step)).length,
		0,
	);
	const source = await text(ctx.root, "zh");
	const row = ctx.status.entries.find(
		(e) => e.zh && source.slice(e.zh.range.from, e.zh.range.to).includes(zh),
	);
	assert.ok(row?.en && row.status === "synced" && row.activity === "idle");
	await shot(ctx.page, `${ctx.step}-accepted`);
}
export async function paired(ctx) {
	const { page, root } = ctx;
	await page.locator(`[data-file="${path}"]`).click();
	await line(page, "zh", "两台录音机分别").waitFor();
	await attach(ctx, true);
	await click(page, "新建会话");
	await shot(page, "12-pinned");
	ctx.step = 13;
	await accept(ctx, "请改写这段", "point toward", "分别面向");
	ctx.step = 14;
	await attach(ctx);
	const size = ctx.status.entries.length;
	await accept(
		ctx,
		"请在这段之后插入一段",
		"Both recorders start together.",
		"两台录音机同时开始记录。",
	);
	assert.equal(ctx.status.entries.length, size + 1);
	await attach(ctx);
	ctx.step = 16;
	const card = await propose(ctx, "冲突前改写");
	const old = await text(root, "en");
	await edit(ctx, "zh", "分别面向", "各自面向");
	await page.keyboard.press("Escape");
	await tab(page);
	await click(card, "尝试接受");
	await page.locator('.agent-patch[data-status="conflicted"]').waitFor();
	assert.equal(await text(root, "en"), old);
	ctx.result.agent = { paired: 2, conflicts: 1, translationsAfterAccept: 0 };
	await shot(page, "14-conflict");
}
