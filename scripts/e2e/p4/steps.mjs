import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import {
	go,
	revision,
	selectFile,
	settle,
	visible,
	waitUntil,
} from "../browser.mjs";
import { chapter } from "../session.mjs";

export const other = "sections/study5.tex";
export const button = (page, name) =>
	page.getByRole("button", { name, exact: true });
export const shot = (page, name) =>
	page.screenshot({ path: `out/r/p4/${name}.png`, scale: "css" });
export const git = (root, ...args) =>
	execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
export const text = (root, path = chapter) =>
	readFile(join(root, path), "utf8");
export async function sourceTab(page) {
	await page.locator('[data-tab-panel-id="source"]').click();
	const editor = page.locator(".original .cm-content");
	await editor.waitFor();
	await editor.focus();
	await page.waitForFunction(() =>
		document.activeElement?.matches(".original .cm-content"),
	);
}
export async function diffTab(page) {
	await page.locator('[data-tab-panel-id="diff"]').click();
	await page.locator(".comparison").waitFor();
}
const entry = (page, id) => page.locator(`[data-entry="${id}"]`);
export async function selectVersion(page, id) {
	const item = entry(page, id);
	const group = page.locator(".automatic").filter({ has: item });
	if ((await group.count()) && !(await group.evaluate((el) => el.open)))
		await group.locator("summary").click();
	await item.click();
}
export const section = (page, path = chapter) =>
	page.locator(`.comparison [data-path="${path}"]`);
export const paragraph = (page, mark) =>
	section(page).locator("article").filter({ hasText: mark });

async function saveShortcut({ page, root, events }, shortcut) {
	const dialogs = [];
	const close = async (d) => {
		dialogs.push(d.message());
		await d.dismiss();
	};
	page.on("dialog", close);
	const count = events.saves.length;
	await page.keyboard.press(shortcut);
	await page.locator(".topbar").getByText("已保存", { exact: true }).waitFor();
	assert.equal(events.saves[count], chapter);
	if (shortcut === "Control+s") {
		assert.ok((await text(root)).includes("仍值得调整仪器"));
		await shot(page, "review/saved");
	}
	await page
		.locator(".topbar output")
		.waitFor({ state: "detached", timeout: 3500 });
	page.off("dialog", close);
	assert.deepEqual(dialogs, []);
	assert.equal(await page.evaluate(() => window.shortcuts.at(-1)), true);
	assert.equal(events.entries.length, 0);
}
async function decline(ctx) {
	const { page, root, source } = ctx;
	await shot(page, "01-setup");
	await button(page, "暂不").click();
	await selectFile(page, chapter);
	await visible(page, 10);
	await go(page, source, "H22cA", "值得调整仪器");
	const base = await revision(page);
	await page.keyboard.insertText("仍");
	await saveShortcut(ctx, "Control+s");
	const frame = await settle(page, base + 1);
	assert.equal(frame.diagnostics.length, 0);
	await pause(550);
	assert.equal(existsSync(join(root, ".git")), false);
	assert.equal(existsSync(join(root, ".gitignore")), false);
	assert.ok((await text(root)).includes("仍值得调整仪器"));
	await page.keyboard.press("Backspace");
	await waitUntil(async () => (await text(root)) === source);
	return frame.revision;
}
export async function initialize(ctx) {
	const { page, root } = ctx;
	const preview = await decline(ctx);
	await button(page, "历史").click();
	await button(page, "启用历史").click();
	await page.getByText("暂无历史。", { exact: false }).waitFor();
	assert.equal(git(root, "rev-parse", "--show-toplevel"), root);
	const ignore = await text(root, ".gitignore");
	assert.ok(ignore.includes("/.leaf/cache/") && ignore.includes("*.aux"));
	await shot(page, "01-enabled");
	await page.locator(".new-version").click();
	await page.getByLabel("里程碑名称").focus();
	await saveShortcut(ctx, "Meta+s");
	return {
		declined: true,
		save: {
			editor: "Control+s",
			sidebar: "Meta+s",
			prevented: true,
			dialogs: 0,
			downloads: 0,
			disk: true,
			faded: true,
			entries: 0,
		},
		preview,
		ownRoot: true,
		ignore,
		empty: true,
	};
}

export async function automatic({ page, root, source, events }) {
	await page.locator(".cm-content").focus();
	await go(page, source, "H22cA", "值得调整仪器");
	await page.keyboard.insertText("仍");
	await pause(270);
	await page.keyboard.insertText("然");
	const start = performance.now();
	await pause(270);
	assert.equal(events.entries.length, 0);
	await page.getByText("另有 1 个自动保存版本").waitFor();
	const quiet = performance.now() - start;
	const id = git(root, "rev-parse", "refs/leaf/snapshots");
	assert.equal(events.entries[0].id, id);
	assert.equal(git(root, "branch", "--list"), "");
	await pause(570);
	assert.equal(events.entries.length, 1);
	assert.equal(git(root, "rev-list", "--count", "refs/leaf/snapshots"), "1");
	assert.equal(await entry(page, id).getAttribute("aria-pressed"), "true");
	assert.equal(await entry(page, id).isVisible(), false);
	await shot(page, "02-idle");
	await selectVersion(page, id);
	await page.getByText("与所选版本相同").waitFor();
	await sourceTab(page);
	assert.match(await entry(page, id).innerText(), /^自动保存 · \d{2}:\d{2}$/);
	await page.locator(".automatic summary").click();
	return { id, quiet, noBranch: true, count: events.entries.length };
}

export async function milestone({ page, root, source }) {
	await page.getByLabel("里程碑名称").fill("初稿");
	await page.locator(".cm-content").focus();
	await go(page, source, "H22bA", "在背景段");
	await page.keyboard.insertText("复核：");
	await button(page, "创建里程碑").click();
	await page.getByText("里程碑 · 初稿", { exact: true }).waitFor();
	assert.equal(await page.locator(".automatic").count(), 1);
	const status = git(root, "status", "--short");
	assert.equal(status, "");
	assert.equal(git(root, "log", "--format=%s"), "初稿");
	assert.equal(
		await page.locator("[data-entry]").first().getAttribute("data-source"),
		"user",
	);
	await diffTab(page);
	await page
		.locator(".changes>summary")
		.filter({ hasText: "里程碑 · 初稿" })
		.waitFor();
	await page.getByText("与所选版本相同").waitFor();
	await shot(page, "03-milestone");
	await sourceTab(page);
	await go(page, await text(root), "H22cA", "保留方向未决");
	await page.keyboard.insertText("暂时");
	await page.locator(".automatic").nth(1).waitFor();
	assert.equal(await page.locator(".automatic[open]").count(), 0);
	await page.locator(".timeline>.automatic:first-child").waitFor();
	assert.equal(git(root, "log", "--format=%s"), "初稿");
	return { status, log: git(root, "log", "--oneline") };
}

export async function expand(page) {
	const file = section(page);
	await file.waitFor();
	if (!(await file.evaluate((el) => el.open)))
		await file.locator("summary").click();
}
export async function checkFiles(page, paths) {
	const list = page.locator(".comparison [data-path]");
	assert.deepEqual(
		await list.evaluateAll((rows) => rows.map((row) => row.dataset.path)),
		paths,
	);
	assert.equal(
		await page.locator(".changes>summary span").innerText(),
		String(paths.length),
	);
}
async function inspectFiles(page) {
	await checkFiles(page, [chapter, other]);
	await page
		.locator(".changes>summary")
		.filter({ hasText: /自 自动保存 · .*以来的改动/ })
		.waitFor();
	await page
		.locator("nav")
		.screenshot({ path: "out/r/p4/review/list.png", scale: "css" });
	await expand(page);
}
export async function compare({ page, root, source, second }, id) {
	await page.locator(".cm-content").focus();
	await go(page, source, "H23bA", "现场草图");
	await page.keyboard.press("Control+Shift+k");
	await append(page, "新增独立段落，核对水位。");
	await selectFile(second, other);
	await append(second, "另一个文件保留的修改。");
	await waitUntil(async () => (await text(root, other)).includes("另一个文件"));
	await selectFile(second, chapter);
	await go(second, source, "H22cA", "值得调整仪器");
	await selectVersion(page, id);
	await section(page, other).waitFor();
	await inspectFiles(page);
	assert.ok(!(await text(root)).includes("H23bA"));
	const deleted = paragraph(page, "H23bA");
	await deleted.getByText(/原块已丢失/).waitFor();
	assert.equal(await deleted.locator("button").count(), 0);
	await deleted.scrollIntoViewIfNeeded();
	await shot(page, "04-deleted");
	const modified = paragraph(page, "H22cA");
	assert.match(await modified.locator(".old").innerText(), /这里保留方向未决/);
	assert.match(
		await modified.locator(".new").innerText(),
		/这里暂时保留方向未决/,
	);
	assert.match(await paragraph(page, "新增独立段落").innerText(), /新增/);
	assert.equal(await modified.locator(".new mark").innerText(), "暂时");
	await modified.evaluate((el) => el.scrollIntoView({ block: "start" }));
	await page
		.locator(".comparison")
		.screenshot({ path: "out/r/p4/review/diff.png", scale: "css" });
	await shot(page, "04-compare");
	return {
		paths: await page
			.locator(".comparison [data-path]")
			.evaluateAll((els) => els.map((el) => el.dataset.path)),
		changes: await section(page).locator("article strong").allTextContents(),
		deletedUnavailable: true,
	};
}
async function append(page, paragraph) {
	await page.keyboard.press("Control+End");
	await page.keyboard.press("Enter");
	await page.keyboard.press("Enter");
	await page.keyboard.insertText(paragraph);
	await page.keyboard.press("Enter");
}
