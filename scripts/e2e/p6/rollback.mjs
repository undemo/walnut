import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { sourceTab } from "../p4/steps.mjs";
import {
	button,
	click,
	edit,
	openStudy,
	path,
	shot,
	text,
	updated,
	wait,
} from "./steps.mjs";

async function baseline(root) {
	const read = (file) => readFile(join(root, ".leaf", file), "utf8");
	return {
		en: await text(root, "en"),
		zh: await text(root, "zh"),
		terms: await read("glossary.toml"),
		alignment: JSON.parse(await read("align.json")),
	};
}
async function milestone(page) {
	await click(page, "历史");
	await page.getByText("里程碑 · 初译", { exact: true }).click();
	await button(page, "回滚项目").waitFor();
}
export async function restore(ctx, old) {
	ctx.step = 8;
	const { page, root } = ctx;
	const edited = await baseline(root);
	await milestone(page);
	await click(page, "回滚项目");
	await click(page.locator(".action-dialog"), "回滚");
	await button(page, "撤销").waitFor();
	assert.deepEqual(await baseline(root), old);
	await wait(() => ctx.status.entries.every((e) => e.status === "synced"));
	await shot(page, "08-project");
	await click(page, "撤销");
	await page.getByText("已撤销", { exact: true }).waitFor();
	assert.deepEqual(await baseline(root), edited);
	await wait(() => ctx.status.entries.some((e) => e.status === "pinned"));
	await shot(page, "08-undo");
	const file = page.locator(`.comparison [data-path="${path}"]`);
	await file.locator("summary").click();
	await click(file, "回滚文件");
	await click(page.locator(".action-dialog"), "回滚");
	await button(page, "撤销").waitFor();
	assert.equal(await text(root, "en"), old.en);
	assert.equal(await text(root, "zh"), edited.zh);
	await wait(() =>
		ctx.status.entries.some(
			(e) => e.status === "zh-stale" || e.status === "conflict",
		),
	);
	await shot(page, "08-file");
	await click(page, "撤销");
	await page.getByText("已撤销", { exact: true }).waitFor();
	await click(page, "回滚项目");
	await click(page.locator(".action-dialog"), "回滚");
	await wait(async () => (await text(root, "zh")) === old.zh);
	await sourceTab(page);
	await click(page, "文件");
}
export { baseline };
export async function unavailable(ctx) {
	const { page, root } = ctx;
	await openStudy(page);
	await page.getByText(/未配置模型凭据/).waitFor();
	await edit(ctx, "zh", "较弱", "稍弱");
	await updated(ctx, "稍弱", "zh");
	assert.ok(await button(page, "重新翻译").isDisabled());
	assert.match(await text(root, "en"), /weaker/);
	await shot(page, "09-no-key");
	await edit(ctx, "zh", "稍弱", "较弱");
	await updated(ctx, "较弱", "zh");
}
export async function failures(ctx) {
	const { page, root, result } = ctx;
	await openStudy(page);
	const before = await text(root, "en");
	await edit(ctx, "zh", "较弱", "离线");
	await page.getByText("模型调用失败").waitFor();
	assert.equal(await text(root, "en"), before);
	await shot(page, "09-offline");
	await click(page, "重试");
	await updated(ctx, "stronger");
	await shot(page, "09-retry");
	const n = result.requests.length;
	await edit(ctx, "zh", "简单", "错例");
	await page.getByText("译文校验失败").waitFor();
	assert.equal(result.requests.length - n, 2);
	assert.ok((await text(root, "en")).includes("simple model"));
	await shot(page, "09-invalid");
}
export async function draft(ctx) {
	const { page } = ctx;
	await page.getByText("中译英", { exact: true }).click();
	await page.getByLabel("目标路径").fill("main.tex");
	await page
		.getByLabel("中文草稿")
		.fill("\\section{声学}\n\n两个记录仪相对放置。");
	await click(page, "导入草稿");
	await page.locator(".bilingual [role=alert]").waitFor();
	await shot(page, "10-conflict");
	await page.getByLabel("目标路径").fill("draft.tex");
	await click(page, "导入草稿");
	await page
		.locator(".original .cm-line")
		.filter({ hasText: "Two recorders face one another." })
		.waitFor();
	await page
		.locator(".shadow .cm-line")
		.filter({ hasText: "两个记录仪相对放置。" })
		.waitFor();
	await shot(page, "10-draft");
	await page.reload();
	await click(page, "打开已有中文稿 · draft.tex");
	await page
		.locator(".shadow .cm-line")
		.filter({ hasText: "两个记录仪相对放置。" })
		.waitFor();
	assert.equal(
		await page.locator(".bilingual button").filter({ hasText: "续做" }).count(),
		0,
	);
	await shot(page, "10-reopened");
}
