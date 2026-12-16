import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";
import { go } from "../browser.mjs";
import { frame, ready, tap } from "../p3/ui.mjs";
import { sourceTab } from "../p4/steps.mjs";
import { click, wait } from "../p6/steps.mjs";

export const shot = (page, name) =>
	page.screenshot({ path: `out/r/p7/${name}.png`, scale: "css" });
export const tree = (page, path) => page.locator(`[data-file="${path}"]`);
export const source = ({ root }, path) => readFile(`${root}/${path}`, "utf8");
export const active = (page, path) =>
	page.locator(`.original[data-path="${path}"]`).waitFor();
export const editor = (page) => page.locator(".original .cm-content");
export const asset = (name) => `fixtures/assets/${name}`;

export async function drop(
	{ page, result },
	target,
	file,
	name = basename(file),
) {
	const receipt = page.waitForResponse(
		(r) => new URL(r.url()).pathname === "/assets",
	);
	const bytes = (await readFile(file)).toString("base64");
	await target.evaluate(
		(el, { name, bytes }) => {
			const dataTransfer = new DataTransfer();
			dataTransfer.items.add(new File([Uint8Array.fromBase64(bytes)], name));
			for (const type of ["dragover", "drop"])
				el.dispatchEvent(
					new DragEvent(type, {
						dataTransfer,
						bubbles: true,
						cancelable: true,
					}),
				);
		},
		{ name, bytes },
	);
	const res = await receipt;
	const body = await res.json();
	result.uploads.push({
		name,
		status: res.status(),
		path: body.path,
		code: body.code,
	});
	await page.locator(".transfers output").waitFor({ state: "detached" });
	if (!res.ok()) return body;
	assert.equal(res.status(), 201);
	if (await page.locator(".file-actions").count())
		await tree(page, body.path).waitFor();
	return body;
}
export async function menu(ctx, path, label, prompt) {
	await tree(ctx.page, path).click({ button: "right" });
	await click(ctx.page.locator(".pin-selection"), label);
	if (label !== "添加到 Agent") await submit(ctx, prompt);
}
export async function submit(ctx, name) {
	const dialog = ctx.page.locator(".action-dialog");
	ctx.dialog = await dialog.innerText();
	if (name) await dialog.locator("input").fill(name);
	if (ctx.cancel) await click(dialog, "取消");
	else await dialog.locator("[type=submit]").click();
	ctx.cancel = false;
}
export async function replace(ctx, path, before, after) {
	const { page } = ctx;
	await editor(page).focus();
	await go(page, await source(ctx, path), before, before);
	await page.keyboard.down("Shift");
	for (const _ of before) await page.keyboard.press("ArrowRight");
	await page.keyboard.up("Shift");
	assert.equal(await page.evaluate(() => getSelection().toString()), before);
	await page.keyboard.insertText(after);
	await wait(async () => (await source(ctx, path)).includes(after));
}
export async function compiled(ctx) {
	const { page } = ctx;
	await wait(() => ctx.revision > 0);
	await ready(page, ctx.revision);
	const f = await frame(page);
	assert.equal(f.stage, "converged");
	assert.deepEqual(
		f.diagnostics.filter((d) => d.severity === "error"),
		[],
	);
	return f.revision;
}
export async function locate(ctx) {
	const { page } = ctx;
	const revision = await compiled(ctx);
	await editor(page).focus();
	await go(
		page,
		await source(ctx, "sections/study1.tex"),
		"Two recorders",
		"recorders",
	);
	const count = await page.evaluate(() => syncTrace.replies.length);
	await page.keyboard.press("Alt+Enter");
	const rect = await page.locator(".pdf-flash").first().boundingBox();
	assert.ok(rect);
	await tap(page, { x: rect.x, y: rect.y, w: rect.width, h: rect.height });
	await page.waitForFunction((n) => syncTrace.replies.length >= n + 2, count);
	const replies = await page.evaluate((n) => syncTrace.replies.slice(n), count);
	assert.ok(replies.every((r) => !r.error));
	assert.ok(
		JSON.stringify(replies.at(-1).result).includes("sections/study1.tex"),
	);
	return { revision, methods: replies.map((r) => r.method) };
}
export async function restore(ctx, path) {
	const { page, result } = ctx;
	const id = await wait(() => ctx.before);
	await click(page, "历史");
	const entry = page.locator(`[data-entry="${id}"]`);
	await entry.waitFor({ state: "attached" });
	const kind = await entry.getAttribute("data-source");
	if (kind === "idle")
		await page
			.locator(".automatic")
			.filter({ has: entry })
			.locator("summary")
			.click();
	await entry.click();
	result.restores.push({ id, kind, scope: path ?? "project" });
	if (path) {
		const file = page.locator(`.comparison [data-path="${path}"]`);
		await file.locator("summary").click();
		await click(file, "回滚文件");
	} else await click(page, "回滚项目");
	await submit(ctx);
	await page.getByRole("button", { name: "撤销", exact: true }).waitFor();
	await sourceTab(page);
	await click(page, "文件");
}
