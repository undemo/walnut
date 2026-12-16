import assert from "node:assert/strict";
import {
	go,
	hashes,
	revision,
	selectFile,
	settle,
	waitUntil,
} from "../browser.mjs";
import { boxMode, drag, ready, region, selection } from "../p3/ui.mjs";
import {
	button,
	checkFiles,
	expand,
	paragraph,
	sourceTab,
	text,
} from "../p4/steps.mjs";
import { chapter } from "../session.mjs";

export const shot = (page, name) =>
	page.screenshot({ path: `out/r/p5/${name}.png`, scale: "css" });
export const cards = (page, status) =>
	page.locator(`.agent-patch[data-status="${status}"]`);
export const tab = (page) => page.keyboard.press("Control+k");
export const first = "排水泵启动的振动",
	second = "按净变化的符号记";
export async function send(page, message, wait = true) {
	const completed = page.locator(".exchange[aria-busy=false]");
	const n = await completed.count();
	await page.locator(".agent textarea").fill(message);
	await button(page, "发送").click();
	if (!wait) return;
	await completed.nth(n).waitFor();
	await button(page, "发送").waitFor();
	await page.getByLabel("上下文用量").hover();
	return page.locator(".agent-context [role=tooltip]").innerText();
}
function mark(quote) {
	return quote === first
		? "H22aA"
		: quote === "背景水位若被当成"
			? "H22bA"
			: "H22cA";
}
export function replace(source, quote, after) {
	const line = source.split("\n").find((line) => line.includes(mark(quote)));
	assert.ok(line.includes(quote));
	return source.replace(line, line.replace(quote, after));
}
async function select({ page, root }, quote) {
	await page.locator(".cm-content").focus();
	await go(page, await text(root), mark(quote), quote);
	for (const _ of quote) await page.keyboard.press("Shift+ArrowRight");
	await selection(page, quote);
}
export async function attach(ctx, quote) {
	await select(ctx, quote);

	await ctx.page
		.locator(".attachments blockquote")
		.filter({ hasText: quote })
		.waitFor();
}
export async function manual(ctx, quote, after) {
	const before = await text(ctx.root);
	await select(ctx, quote);
	const rev = await revision(ctx.page);
	await ctx.page.keyboard.insertText(after);
	await settle(ctx.page, rev + 1);
	const expected = replace(before, quote, after);
	await waitUntil(async () => (await text(ctx.root)) === expected);
	return expected;
}
async function dragSource(page, events) {
	const before = events.selections;
	const row = page
		.locator(".cm-content .cm-line")
		.filter({ hasText: "H22cA" })
		.first();
	await row.scrollIntoViewIfNeeded();
	await row.hover({ trial: true });
	const pos = await row.boundingBox();
	assert.ok(pos);
	await page.mouse.move(pos.x + 10, pos.y + 9);
	await page.mouse.down();
	await page.mouse.move(pos.x + 210, pos.y + 9, { steps: 16 });
	await page.waitForTimeout(180);
	assert.equal(events.selections, before);
	await page.mouse.up();
	await waitUntil(() => events.selections === before + 1);
	assert.equal(await page.locator(".agent").count(), 0);
	await tab(page);
	await page
		.locator(".attachments")
		.getByText(/当前选区/)
		.waitFor();
	await page.locator(".agent textarea").focus();
	await button(page, "移除选区 1").click();
	return { duringDrag: 0, afterMouseup: events.selections - before };
}
export async function create({ page, events, root }) {
	await button(page, "历史").click();
	await button(page, "更新规则").click();
	await page.locator(".new-version").click();
	await page.getByLabel("里程碑名称").fill("修改前");
	await button(page, "创建里程碑").click();
	await page.getByText("里程碑 · 修改前", { exact: true }).waitFor();
	await button(page, "文件").click();
	await selectFile(page, chapter);
	await go(page, await text(root), "H22cA", "值得调整仪器");
	const drag = await dragSource(page, events);
	const models = page.getByLabel("模型", { exact: true });
	await button(page, "新建会话").click();
	await waitUntil(
		async () => await page.getByLabel("会话", { exact: true }).inputValue(),
	);
	await shot(page, "01-session");
	return { drag, models: await models.locator("option").allTextContents() };
}

async function boxSelection(page) {
	await page.keyboard.press("Escape");
	await ready(page);
	await boxMode(page);
	const target = region("zh-02");
	await drag(page, { ...target, rect: { ...target.rect, x: 131, width: 378 } });

	await button(page, "固定到 Agent").click();
	await tab(page);
	const quote = (await page.locator(".attachments blockquote").innerText())
		.split("\n")
		.at(-1);
	assert.equal(
		quote,
		"为判断这点差异是否值得调整仪器，另从不含波峰的复测段估计慢变项。",
	);
	await page
		.locator(".attachments")
		.getByText(/已固定/)
		.waitFor();
	await shot(page, "02-selection");
	return quote;
}
export async function box({ page, root, events }) {
	const source = await text(root),
		rev = await revision(page);
	const quote = await boxSelection(page);
	const usage = await send(page, "让这段更简洁");
	const card = cards(page, "proposed");
	await card.locator(".path").click();
	await page.locator(".agent-mark").first().waitFor();
	assert.equal(
		(await page.locator(".agent-mark").allTextContents()).join(""),
		quote,
	);
	await page.locator(".tool-log > summary").click();
	await button(card, "原位试读").click();
	const trial = page.locator(".original .trial");
	await trial.waitFor();
	assert.equal(await trial.locator(".old").textContent(), quote);
	assert.equal(await text(root), source);
	assert.equal(await revision(page), rev);
	assert.ok(events.deltas > 1);
	await shot(page, "02-proposal");
	return {
		quote,
		usage,
		deltas: events.deltas,
		rev,
		after: await trial.locator(".new").textContent(),
	};
}
async function updated(page, rev, before) {
	await settle(page, rev + 1);
	await waitUntil(async () => (await hashes(page))[9] !== before);
	return (await hashes(page))[9];
}
export async function accept({ page, root, events }, { quote, after, rev }) {
	const source = await text(root),
		before = (await hashes(page))[9];
	await page.keyboard.press("Control+Enter");
	await page.locator(".agent-mark").waitFor({ state: "detached" });
	const changed = await updated(page, rev, before);
	assert.equal(await text(root), replace(source, quote, after));
	await page
		.locator(".cm-content")
		.getByText(after, { exact: false })
		.first()
		.waitFor();
	assert.equal(events.snapshots.length, 1);
	await shot(page, "03-accepted");
	await button(page, "历史").click();
	await page.locator("[data-source=agent]").waitFor();
	await page.getByText("里程碑 · 修改前", { exact: true }).click();
	await expand(page);
	await checkFiles(page, [chapter]);
	const action = button(paragraph(page, "H22cA"), "回滚此段");
	await action.waitFor();
	await shot(page, "03-history");
	await action.click();
	await button(page.locator(".action-dialog"), "回滚").click();
	await page.locator(".restore-notice").waitFor();
	await sourceTab(page);
	await button(page, "文件").click();
	const restored = await updated(page, rev + 1, changed);
	assert.equal(restored, before);
	assert.equal(await text(root), source);
	await page
		.locator(".cm-content")
		.getByText(quote, { exact: false })
		.first()
		.waitFor();
	await tab(page);
	await cards(page, "accepted").waitFor();
	return { before, changed, restored, snapshot: events.snapshots[0] };
}
export async function conflict(ctx) {
	const { page, root, events } = ctx;
	const before = events.selections;
	const quote = "背景水位若被当成";
	await attach(ctx, quote);
	assert.equal(events.selections, before + 1);
	await pinSource(ctx, quote);
	await shot(page, "04-selection");
	await send(page, "润色选区");
	assert.equal(await page.locator(".attachments blockquote").count(), 0);
	const expected = await manual(ctx, quote, "若将背景水位当成");
	const rev = await revision(page);
	await page.keyboard.press("Escape");
	await tab(page);
	await button(page, "尝试接受").click();
	const card = cards(page, "conflicted");
	await card.waitFor();
	assert.equal(await text(root), expected);
	assert.equal(await revision(page), rev);
	assert.equal(events.snapshots.length, 1);
	await shot(page, "04-conflict");
	return {
		quote,
		reason: await card.locator("small").last().innerText(),
		written: false,
	};
}
async function pinSource(ctx, quote) {
	const { page } = ctx;
	await page.keyboard.press("Escape");
	await selection(page, quote);
	const { x, y } = await page.evaluate(() => {
		const rect = getSelection().getRangeAt(0).getBoundingClientRect();
		return { x: rect.x + 4, y: rect.y + 5 };
	});
	await page.mouse.click(x, y, { button: "right" });
	await button(page, "添加到 Agent").click();
	await tab(page);
	await page
		.locator(".attachments")
		.getByText(/已固定/)
		.waitFor();
	await attach(ctx, first);
	const cards = page.locator(".attachments blockquote");
	assert.equal(await cards.count(), 2);
	await shot(page, "04-pinned");
	await button(page, "移除选区 2").click();
	assert.ok((await cards.innerText()).includes(quote));
}
export async function question(ctx) {
	const { page } = ctx;
	await button(page, "新建会话").click();
	await page.locator(".exchange").first().waitFor({ state: "detached" });
	await button(page, "移除选区 1").click();
	assert.equal(await page.locator(".attachments blockquote").count(), 0);
	const usage = await send(page, "第三章讲了什么");
	await page.locator(".answer").filter({ hasText: "横向布点" }).waitFor();
	assert.equal(await page.locator(".agent-patch").count(), 0);
	await page.locator(".tool-log > summary").click();
	const calls = page.locator(".tool-log details summary");
	const history = await calls.allTextContents();
	assert.deepEqual(history, ["outline · 完成", "read_blocks · 完成"]);
	for (const item of await calls.all()) await item.click();
	await shot(page, "05-answer");
	return { usage, calls: history };
}

export async function trial(
	page,
	accept,
	card = cards(page, "proposed").first(),
) {
	await button(card, "原位试读").click();
	await page.locator(".original .trial").waitFor();
	await page.keyboard.press(accept ? "Control+Enter" : "Alt+Shift+Backspace");
	await page.locator(".trial").first().waitFor({ state: "hidden" });
}
