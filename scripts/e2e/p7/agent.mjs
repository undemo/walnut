import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { frame } from "../p3/ui.mjs";
import { tab } from "../p5/steps.mjs";
import { button, click, line, wait } from "../p6/steps.mjs";
import {
	active,
	asset,
	compiled,
	drop,
	menu,
	replace,
	restore,
	shot,
	source,
	submit,
	tree,
} from "./steps.mjs";

const study = "sections/study6.tex",
	renamed = "sections/height.tex",
	windowPath = "sections/study4.tex";
async function proposal(ctx, path, dual, file) {
	const { page } = ctx;

	await page
		.locator(".attachments blockquote")
		.filter({ hasText: path })
		.waitFor();
	const before = await source(ctx, file);
	const question = dual
		? "这是脉冲积分窗口，请在 Window Length 合适位置插图。"
		: "这是低位话筒与地面反射示意图，请把这张图插到论文合适的位置。";
	const turns = await page.locator(".exchange[aria-busy=false]").count();
	await page.locator(".agent textarea").fill(question);
	await click(page, "发送");
	const card = page.locator('.agent-patch[data-status="proposed"]');
	await card.waitFor();
	await page.locator(".exchange[aria-busy=false]").nth(turns).waitFor();
	assert.equal(await card.locator(".path").innerText(), file);
	await click(card, "原位试读");
	await page.locator(".original .trial").waitFor();
	const edits = [await page.locator(".original .trial .new").textContent()];
	if (dual) edits.push(await page.locator(".shadow .trial .new").textContent());
	assert.equal(edits.length, dual ? 2 : 1);
	for (const edit of edits)
		assert.ok(
			edit.includes(path) &&
				edit.includes("width=0.9") &&
				edit.includes("\\label{fig:"),
		);
	assert.ok(edits[0].startsWith(before.split("\n")[1]));
	if (dual) assert.ok(edits[1].includes("脉冲积分窗口"));
	assert.equal(await source(ctx, file), before);
	await shot(page, dual ? "08-proposal" : "07-proposal");
	return { card, before, edits };
}
async function review(ctx, path, dual, accept) {
	const { page } = ctx;
	const file = dual ? windowPath : study;
	const { card, before, edits } = await proposal(ctx, path, dual, file);
	ctx.revision = (await frame(page)).revision + 1;
	await page.keyboard.press(accept ? "Control+Enter" : "Alt+Shift+Backspace");
	await tab(page);
	await card.waitFor({ state: "detached" });
	if (!accept) {
		await page.locator('[data-status="rejected"]').waitFor();
		assert.equal(await source(ctx, file), before);
		return;
	}
	await page.locator('[data-status="accepted"]').last().waitFor();
	await page.keyboard.press("Escape");
	await wait(async () => (await source(ctx, file)).includes(edits[0]));
	if (dual)
		await wait(async () =>
			(await source(ctx, `.leaf/zh/${file}`)).includes(edits[1]),
		);
	const revision = await compiled(ctx);
	await line(page, "en", "\\caption{").click();
	await page.keyboard.press("Alt+Enter");
	const flash = page.locator(".pdf-flash").first();
	await flash.waitFor();
	const sheet = await flash.evaluate(
		(node) => node.closest("[data-sheet]").dataset.sheet,
	);
	await page
		.locator(`[data-sheet="${sheet}"] img`)
		.evaluate((img) => img.decode());
	await shot(page, dual ? "08-accepted" : "07-accepted");
	return { file, path, changes: edits.length, revision, sheet };
}
export async function single(ctx) {
	const { page, result } = ctx;
	await click(page, "新建文件夹");
	await submit(ctx, "figures");
	const { path } = await drop(
		ctx,
		tree(page, "figures"),
		asset("microphone-height.webp"),
	);
	await tree(page, study).click();
	await active(page, study);
	await menu(ctx, path, "添加到 Agent");
	await page
		.locator(".attachments blockquote")
		.filter({ hasText: path })
		.waitFor();
	await shot(page, "07-attached");
	await click(page, "移除文件 1");
	await page.locator(".attachments blockquote").waitFor({ state: "detached" });
	for (const accept of [false, true]) {
		await tree(page, path).dragTo(page.locator(".agent"));
		result.single = await review(ctx, path, false, accept);
	}
	await click(page, "历史");
	await page.locator('[data-source="agent"]').first().waitFor();
	await shot(page, "07-snapshot");
}

async function paired(ctx, path) {
	const files = JSON.parse(await source(ctx, ".leaf/align.json")).files;
	return {
		pairs: files[path],
		zh: await source(ctx, `.leaf/zh/${path}`),
		en: await source(ctx, path),
	};
}
async function lock(page, path) {
	await tree(page, path).click();
	await active(page, path);
	await line(page, "zh", "声").waitFor();
	await line(page, "en", "The floor reflection").click();
	if (!(await page.locator(".bilingual").evaluate((e) => e.open)))
		await page.locator(".bilingual>summary").click();
}
async function move(ctx) {
	const { page, result } = ctx;
	await click(page, "文件");
	await click(page, "布局预设");
	await click(page, "双语四栏");
	await click(page, "开始英译中");
	await page
		.locator('.init-progress[data-state="completed"]')
		.waitFor({ timeout: 60000 });
	await lock(page, study);
	await click(page, "锁定");
	await button(page, "解锁").waitFor();
	const old = await paired(ctx, study);
	assert.ok(old.pairs.some((p) => p.pinned));
	await menu(ctx, study, "重命名", "height.tex");
	await active(page, renamed);
	await line(page, "zh", "声").waitFor();
	assert.deepEqual(await paired(ctx, renamed), old);
	await tree(page, "main.tex").click();
	await active(page, "main.tex");
	await replace(ctx, "main.tex", "sections/study6", "sections/height");
	await lock(page, renamed);
	await button(page, "解锁").waitFor();
	await shot(page, "08-lock");
	await replace(ctx, renamed, "grows more rapidly", "grows much more rapidly");
	await wait(async () => (await paired(ctx, renamed)).zh !== old.zh);
	await page.locator(".block-menu.pair-synced").waitFor();
	result.moved = {
		from: study,
		to: renamed,
		matched: old.pairs.length,
		translated: true,
	};
}
export async function dual(ctx) {
	const { page, result, root } = ctx;
	await move(ctx);
	await tree(page, windowPath).click();
	await active(page, windowPath);
	await line(page, "zh", "声").waitFor();
	await tab(page);
	const { path } = await drop(
		ctx,
		page.locator(".agent"),
		asset("pulse-window.svg"),
	);
	result.dual = await review(ctx, path, true, true);

	const before = await paired(ctx, renamed);
	await menu(ctx, renamed, "删除");
	await tree(page, renamed).waitFor({ state: "detached" });
	assert.ok(!existsSync(`${root}/.leaf/zh/${renamed}`));
	assert.equal(
		JSON.parse(await source(ctx, ".leaf/align.json")).files[renamed],
		undefined,
	);
	await restore(ctx);
	await lock(page, renamed);
	await button(page, "解锁").waitFor();
	assert.deepEqual(await paired(ctx, renamed), before);
	result.dual.restored = renamed;
	await shot(page, "08-restored");
}
