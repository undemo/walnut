import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { go, selectFile } from "../browser.mjs";
import { frame } from "../p3/ui.mjs";
import { click, line, path, wait } from "../p6/steps.mjs";
import {
	active,
	asset,
	drop,
	editor,
	locate,
	menu,
	replace,
	restore,
	shot,
	source,
	submit,
	tree,
} from "./steps.mjs";

async function view({ page, result }, file, name) {
	await tree(page, file).click();
	await page.waitForFunction(
		() => document.querySelector("dialog img")?.naturalWidth > 0,
	);
	const image = page.locator("dialog img");
	result.views[file] = await image.evaluate((e) => [
		e.naturalWidth,
		e.naturalHeight,
	]);
	await shot(page, name);
	await page.keyboard.press("Escape");
	await active(page, path);
}
async function insert(ctx, name, file) {
	const { page } = ctx;
	const before = await source(ctx, path);
	const first = before.indexOf("\n\n");
	await editor(page).focus();
	await go(page, before, "Two recorders", "microphones.");
	for (const _ of "microphones.") await page.keyboard.press("ArrowRight");
	const revision = (await frame(page)).revision;
	const { path: stored, snippet } = await drop(ctx, editor(page), asset(name));
	assert.equal(file, stored);
	assert.ok(
		snippet.includes("width=0.9") &&
			snippet.includes(file) &&
			snippet.includes("\\caption{Caption}") &&
			snippet.includes("\\label{fig:"),
	);
	await line(page, "en", file).waitFor();
	await wait(
		async () =>
			(await source(ctx, path)) ===
			before.slice(0, first) + snippet + before.slice(first),
	);
	ctx.revision = revision + 2;
	return locate(ctx);
}
async function images(ctx) {
	const { page, result } = ctx;
	await selectFile(page, path);
	await page.locator(".transfers").evaluate((root) => {
		window.progress = [];
		new MutationObserver(() => {
			if (root.querySelector("progress"))
				window.progress.push(root.textContent);
		}).observe(root, { subtree: true, childList: true, characterData: true });
	});
	const png = "figures/courtyard-layout.png",
		pdf = "figures/pulse-window.pdf";
	result.heic = await insert(ctx, "courtyard-layout.heic", png);
	result.progress = await page.evaluate(() => window.progress);
	assert.ok(result.progress.some((t) => t.includes("传输")));
	assert.ok(result.progress.some((t) => t.includes("处理中")));
	await shot(page, "01-figure");
	result.svg = await insert(ctx, "pulse-window.svg", pdf);
	await shot(page, "02-vector");
	await view(ctx, png, "02-png");
	await view(ctx, pdf, "02-pdf");
	const { path: file } = await drop(
		ctx,
		tree(page, "figures"),
		asset("microphone-height.webp"),
	);
	assert.equal(file, "figures/microphone-height.png");
	await view(ctx, file, "02-webp");
	assert.equal(Math.max(...result.views[file]), 3000);
}
async function copies(ctx) {
	const { page, result } = ctx;
	const before = await source(ctx, path);
	await menu(ctx, "figures", "新建文件夹", "copies");
	const folder = tree(page, "figures/copies");
	const image = asset("courtyard-layout.heic");
	const first = await drop(ctx, folder, image);
	const bytes = await readFile(`${ctx.root}/${first.path}`);
	const second = await drop(ctx, folder, image);
	assert.equal(second.path, "figures/copies/courtyard-layout-2.png");
	assert.deepEqual(bytes, await readFile(`${ctx.root}/${first.path}`));

	const file = "fixtures/en-ieee/main.tex";

	const a = await drop(ctx, page.locator(".file-actions"), file, "notes.dat");
	const b = await drop(ctx, editor(page), file, "notes.dat");
	assert.equal(a.path, "notes.dat");
	assert.equal(b.path, "notes-2.dat");
	assert.equal(b.snippet, null);
	assert.equal(await source(ctx, b.path), await readFile(file, "utf8"));
	assert.equal(await source(ctx, path), before);
	result.noOverwrite = bytes.length;
	await shot(page, "03-copies");
}
async function failures(ctx) {
	const { page, result } = ctx;
	const before = await source(ctx, path);
	const bad = await drop(ctx, editor(page), "/usr/bin/true", "bad.png");
	assert.equal(bad.code, "type_mismatch");
	const fault = page.locator("footer [role=alert]");
	await fault.filter({ hasText: "bad.png" }).waitFor();
	await shot(page, "04-reject");
	assert.equal(await tree(page, "figures/bad.png").count(), 0);
	result.refused = [bad.message];
	for (const [file, to, error] of [
		["main.tex", "other.tex", "主文件"],
		[path, "study2.tex", "已存在"],
	]) {
		await menu(ctx, file, "重命名", to);
		await fault.filter({ hasText: error }).waitFor();
		result.refused.push(await fault.innerText());
		await tree(page, file).waitFor();
	}
	await click(fault, "关闭");
	assert.equal(await source(ctx, path), before);
}
async function manage(ctx) {
	const { page, result } = ctx;
	await click(page, "新建文件夹");
	await submit(ctx, "notes");
	await menu(ctx, "notes", "新建文件", "draft.tex");
	await active(page, "notes/draft.tex");
	await editor(page).focus();
	const draft = "A fresh observation.";
	await page.keyboard.insertText(draft);
	await menu(ctx, "notes/draft.tex", "重命名", "field.tex");
	await active(page, "notes/field.tex");
	await tree(page, "notes/field.tex").dragTo(tree(page, "figures/copies"));
	await submit(ctx);
	const dest = "figures/copies/field.tex";
	await active(page, dest);
	await line(page, "en", draft).waitFor();
	await shot(page, "05-moved");
	ctx.cancel = true;
	await menu(ctx, "figures/copies", "删除");
	await tree(page, dest).waitFor();
	assert.equal(await source(ctx, dest), draft);
	await menu(ctx, "figures/copies", "删除");
	await tree(page, dest).waitFor({ state: "detached" });
	await active(page, "main.tex");
	await restore(ctx, dest);
	await tree(page, dest).click();
	await line(page, "en", draft).waitFor();
	assert.equal(await source(ctx, dest), draft);
	result.restored = dest;
	await shot(page, "05-restored");
	await click(page, "撤销");
	await tree(page, dest).waitFor({ state: "detached" });
	await active(page, "main.tex");
	result.undone = true;
}
async function referenced(ctx) {
	const { page, result } = ctx;
	await selectFile(page, path);
	const before = await source(ctx, path);
	const old = "figures/courtyard-layout.png",
		next = "figures/layout.png";
	await menu(ctx, old, "重命名", "layout.png");
	await tree(page, next).waitFor();
	assert.match(ctx.dialog, /手动更新引用/);
	assert.equal(await source(ctx, path), before);
	await page.waitForFunction(() =>
		syncTrace.frames.at(-1)?.diagnostics.some((d) => d.severity === "error"),
	);
	const revision = (await frame(page)).revision;
	assert.notEqual((await frame(page)).syncState, "ready");
	await shot(page, "06-missing");
	await replace(ctx, path, old, next);
	ctx.revision = revision + 1;
	result.repaired = await locate(ctx);
	await shot(page, "06-repaired");
}
export async function files(ctx) {
	await images(ctx);
	await copies(ctx);
	await failures(ctx);
	await manage(ctx);
	await referenced(ctx);
}
