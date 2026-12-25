import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { preparePaper } from "../../../packages/server/src/fakeTranslation.ts";
import { button, sourceTab } from "../p4/steps.mjs";
import { tab } from "../p5/steps.mjs";
import { click, line } from "../p6/steps.mjs";
import { drop, menu, tree } from "../p7/steps.mjs";
import { startServer } from "../session.mjs";

const out = "out/r/browser";
const study = "sections/study6.tex";
const shot = async (page, name) => {
	await page.mouse.move(3, 3);
	await page.screenshot({
		path: `${out}/${name}.png`,
		scale: "css",
		animations: "disabled",
	});
};
async function theme(page) {
	await page.keyboard.press("Control+,");
	await click(page, "夜间");
	await click(page, "青灰竹影");
	await page.locator("html[data-mode=dark][data-palette=slate]").waitFor();
	const image = page.locator(".pdf .sheet img").first();
	const filter = () => image.evaluate((el) => getComputedStyle(el).filter);
	assert.equal(await filter(), "none");
	await page.getByLabel(/夜间模式 PDF 反色/).check();
	assert.match(await filter(), /invert/);
	await shot(page, "settings");
	await page.keyboard.press("Escape");
	await page.keyboard.press("Control+p");
	await page.getByLabel("查找命令").waitFor();
	await shot(page, "commands");
	await page.keyboard.press("Escape");
	await page.keyboard.press("Control+b");
	await page.locator("nav").waitFor({ state: "hidden" });
	await page.keyboard.press("Control+b");
	await page.locator("nav").waitFor();
}
async function layout(page) {
	const src = await page.locator('[data-tab-panel-id="source"]').boundingBox();
	const pdf = await page.locator(".pdf").boundingBox();
	const x = pdf.x + pdf.width / 2,
		y = pdf.y + pdf.height / 2;
	await page.mouse.move(src.x + 14, src.y + 10);
	await page.mouse.down();
	await page.mouse.move(x, y, { steps: 25 });
	await page.mouse.move(x + 1, y);
	await page.waitForTimeout(260);
	await page.mouse.up();
	await page.waitForFunction(
		() => document.querySelectorAll(".dv-groupview").length === 2,
	);
	await page.reload();
	await page.locator(".original").waitFor();
	assert.equal(await page.locator(".dv-groupview").count(), 2);
	await page
		.locator("html[data-mode=dark][data-palette=slate] .pdf.invert")
		.waitFor({ state: "attached" });
	await shot(page, "restored");
	await click(page, "布局预设");
	await click(page, "重置布局");
	await page.locator(".pdf.invert .sheet img").first().waitFor();
}
async function cursorBlock(page) {
	const row = line(page, "en", "The difference in arrival time");
	await row.click();
	assert.equal(await page.evaluate(() => getSelection().toString()), "");
	await tab(page);
	const card = page.locator(".attachments blockquote");
	await card.filter({ hasText: "当前选区 · 本段" }).waitFor();
	assert.ok((await card.innerText()).includes(await row.innerText()));
	assert.ok(
		await page
			.locator(".agent textarea")
			.evaluate((el) => el === document.activeElement),
	);
	await shot(page, "current-block");
	await page.keyboard.press("Escape");
	await page
		.locator(".original .cm-lineNumbers .cm-gutterElement")
		.filter({ hasText: /^3$/ })
		.click();
	await tab(page);
	await page.locator(".agent textarea").waitFor();
	assert.equal(await card.count(), 0);
	await page.keyboard.press("Escape");
}
async function prepare(page) {
	await tree(page, study).click();
	await cursorBlock(page);
	const row = line(page, "en", "The floor reflection");
	await row.waitFor();
	const b = await row.boundingBox();
	await page.mouse.move(b.x + 15, b.y + 12);
	await page.mouse.down();
	await page.mouse.move(b.x + 234, b.y + 12, { steps: 10 });
	await page.mouse.up();
	await tab(page);
	await page
		.locator(".attachments blockquote")
		.filter({ hasText: "floor" })
		.waitFor();
	assert.equal(await page.locator(".attachments").getByText(/本段/).count(), 0);
	await shot(page, "selection");
	await click(page, "移除选区 1");
	await page.keyboard.press("Escape");
	await click(page, "历史");
	if (await button(page, "更新规则").isVisible()) await click(page, "更新规则");
	await page.locator(".new-version").click();
	await page.getByLabel("里程碑名称").fill("插图前");
	await click(page, "创建里程碑");
	await page.getByText("里程碑 · 插图前", { exact: true }).waitFor();
	await click(page, "文件");
}
async function proposal(page, path) {
	await menu({ page }, path, "添加到 Agent");
	await page
		.locator(".attachments blockquote")
		.filter({ hasText: path })
		.waitFor();
	await page
		.locator(".agent textarea")
		.fill("请在话筒高度一节插入这幅地面反射图。");
	await click(page, "发送");
	await page
		.locator(".agent-float .exchange[aria-busy=false]")
		.last()
		.waitFor();
	await page.locator(".agent-float [data-status=proposed]").waitFor();
}
async function pending(page) {
	const width = async () =>
		Math.round((await page.locator("nav").boundingBox()).width);
	const before = await width();
	await click(page, "原位试读");
	await page.locator(".original .trial").waitFor();
	await page.keyboard.press("Escape");
	await click(page, "历史");
	const chat = page
		.locator("button[data-session]")
		.filter({ hasText: "话筒高度" });
	await chat.click();
	await page.locator(".chat [data-status=proposed]").waitFor();
	assert.equal(before, await width());
	assert.equal(await chat.getAttribute("aria-pressed"), "true");
	assert.equal(await button(page, "回滚项目").count(), 0);
	assert.ok(await page.locator(".timeline [data-entry]").count());
	await shot(page, "timeline-chat");
	await click(page.locator(".chat"), "原位试读");
	await page.locator(".original .trial").waitFor();
	await shot(page, "trial");
	await page.keyboard.press("Alt+Shift+Backspace");
	await page
		.locator(".chat [data-status=rejected]")
		.waitFor({ state: "attached" });
	await click(page, "文件");
}
async function writing(page, result) {
	await prepare(page);
	const { path } = await drop(
		{ page, result },
		tree(page, "figures"),
		"fixtures/assets/microphone-height.webp",
	);
	await proposal(page, path);
	await pending(page);
	assert.ok(
		!(await page.locator(".original .cm-content").innerText()).includes(path),
	);
	await page.getByLabel("关闭对话").click();
	await proposal(page, path);
	await shot(page, "agent");
	await click(page, "原位试读");
	await page.locator(".original .trial").waitFor();
	await page.keyboard.press("Control+Enter");
	await line(page, "en", path).waitFor();
	await click(page, "历史");
	await page.locator('[data-source="agent"]').first().waitFor();
	await page.getByText("里程碑 · 插图前", { exact: true }).click();
	await page.locator(`.comparison [data-path="${study}"] summary`).click();
	await shot(page, "diff");
	await sourceTab(page);
	await click(page, "文件");
}
async function bilingual(page) {
	await tree(page, "sections/study4.tex").click();
	await click(page, "布局预设");
	await click(page, "双语四栏");
	await click(page, "开始英译中");
	await line(page, "zh", "声").waitFor({ timeout: 35000 });
	const title = page
		.locator('.outline-row button[title="Window Length"] .heading-text')
		.first();
	await title.filter({ hasText: "声" }).waitFor();
	const text = await title.textContent();
	await shot(page, "bilingual");
	await click(page, "切换大纲语言");
	await title.filter({ hasText: "Window" }).waitFor();
	await click(page, "切换大纲语言");
	assert.equal(await title.textContent(), text);
	await title.click();
	await page.locator(".pdf-flash").first().waitFor();
}
async function pdf(page) {
	const sheet = page.locator(".sheet").first();
	const width = async () => (await sheet.boundingBox()).width;
	const percent = async () =>
		Number.parseInt(
			await page.getByLabel("适宽", { exact: true }).textContent(),
			10,
		);
	const download = page.waitForEvent("download", { timeout: 30000 });
	await page.getByRole("button", { name: "下载", exact: true }).click();
	await page
		.getByRole("button", { name: "下载 PDF" })
		.click({ timeout: 30000 });
	const file = await download;
	assert.equal(file.suggestedFilename(), "main.pdf");
	const bytes = await readFile(await file.path());
	assert.equal(bytes.subarray(0, 5).toString(), "%PDF-");
	const fit = await width();
	assert.equal(
		fit,
		await page.locator(".pages").evaluate((p) => p.clientWidth - 16),
	);
	const points = Number(await sheet.locator("img").getAttribute("width"));
	const zoom = await percent();
	assert.equal(zoom, Math.round((75 * fit) / points));
	await click(page, "放大 PDF");
	const manual = await percent();
	assert.ok(manual > zoom);
	assert.ok(Math.abs((await width()) - (points * manual) / 75) < 1);
	await page.keyboard.press("Control+0");
	assert.equal(await width(), fit);
	return { bytes: bytes.length, fit, zoom, manual };
}

async function exercise(page, server, result) {
	page.setDefaultTimeout(11000);
	page.on("pageerror", (e) => result.errors.push(e.message.split("?")[0]));
	await page.goto((await server.ready).href);
	await page.locator(".sheet img").first().waitFor({ timeout: 30000 });
	result.pdf = await pdf(page);
	await theme(page);
	await layout(page);
	result.layoutAndTheme = true;
	await writing(page, result);
	result.selectionAndHistory = true;
	result.review = ["rejected", "accepted"];
	await bilingual(page);
	result.bilingual = true;
	assert.deepEqual(result.errors, []);
	result.passed = true;
}
export async function walnutAcceptance(browser) {
	await mkdir(out, { recursive: true });
	const root = await mkdtemp("/tmp/leaf-r-browser-");
	await preparePaper(root);
	await mkdir(`${root}/figures`, { recursive: true });
	const server = startServer(
		root,
		"/cache",
		undefined,
		"scripts/e2e/p7/server.mjs",
	);
	const page = await browser.newPage({
		viewport: { width: 1440, height: 900 },
		deviceScaleFactor: 2,
	});
	const result = { passed: false, errors: [], uploads: [] };
	try {
		await exercise(page, server, result);
	} catch (error) {
		await shot(page, "failure");
		throw error;
	} finally {
		await writeFile("out/r/acceptance.json", JSON.stringify(result, null, 2));
		await page.close();
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
}
if (import.meta.main) {
	const browser = await chromium.launch({
		executablePath: "/usr/bin/chromium",
		args: ["--no-sandbox"],
	});
	try {
		await walnutAcceptance(browser);
	} finally {
		await browser.close();
	}
}
