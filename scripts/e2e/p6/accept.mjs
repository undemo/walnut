import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { preparePaper } from "../../../packages/server/src/fakeTranslation.ts";
import { startServer } from "../session.mjs";
import {
	conflict,
	glossary,
	pinned,
	protectedEdit,
	reverse,
	structural,
} from "./editing.mjs";
import { diagnostics, paired } from "./paired.mjs";
import {
	baseline,
	draft,
	failures,
	restore,
	unavailable,
} from "./rollback.mjs";
import {
	button,
	click,
	line,
	linked,
	observe,
	openStudy,
	refreshed,
	select,
	shot,
	text,
	wait,
} from "./steps.mjs";

async function cancel(ctx) {
	const { page, result } = ctx;
	await click(page, "开始英译中");
	// Wait for both initial batches to report before cancelling between batches.
	await wait(() => ctx.progress?.accepted >= 5);
	await click(page, "取消初始化");
	await wait(() => ctx.progress?.state === "cancelled");
	assert.ok(ctx.progress.accepted < 149);
	result.partial = ctx.progress;
	await shot(page, "01-cancel");
}
async function resume(ctx) {
	const { page, result } = ctx;
	await click(page, "续做英译中");
	await wait(() => ctx.progress?.state === "completed");
	result.resume = ctx.progress;
	assert.equal(ctx.progress.accepted + result.partial.accepted, 149);
	const before = result.requests.length;
	await button(page, "续做英译中").waitFor({ state: "detached" });
	await click(page, "双语");
	await click(page, "双语");
	await page.locator(".shadow").waitFor();
	assert.equal(await button(page, "续做英译中").count(), 0);
	assert.equal(before, result.requests.length);
	await openStudy(page);
	await shot(page, "01-initial");
	result.scroll = await linked(page);
	await click(page, "历史");
	await page.locator(".new-version").click();
	await page.getByLabel("里程碑名称").fill("初译");
	await click(page, "创建里程碑");
	await page.getByText("里程碑 · 初译", { exact: true }).waitFor();
	await click(page, "文件");
}
async function word(ctx) {
	ctx.step = 2;
	const { page, root, result } = ctx;
	const before = await text(root, "en"),
		revision = ctx.frame.revision;
	await select(ctx, "zh", "较弱");
	const row = line(page, "en", "a weaker second return.");
	await row.hover({ trial: true });
	const y = (await row.boundingBox()).y;
	const first = await line(page, "en", "Two recorders").elementHandle();
	await shot(page, "02-before");
	await page.keyboard.insertText("较强");
	const start = performance.now();
	const marker = page
		.locator(".original .translated-word")
		.filter({ hasText: "stronger" });
	await marker.waitFor();
	const ms = performance.now() - start;
	const next = (
		await line(page, "en", "a stronger second return.").boundingBox()
	).y;
	await shot(page, "02-highlight");
	assert.ok(Math.abs(y - next) < 2);
	assert.ok(ms < 3000);
	const refreshedRevision = await refreshed(ctx, revision);
	assert.equal(await text(root, "en"), before.replace("weaker", "stronger"));
	const preserved = await first.evaluate((node) => node.isConnected);
	assert.ok(preserved);
	const calls = result.requests.filter((r) => r.step === 2);
	assert.equal(calls.length, 1);
	assert.ok(calls[0].input <= 900 && calls[0].output <= 256);
	result.word = { ms, y, next, revision, refreshedRevision, preserved };
}
function start(ctx, entry) {
	const { root, result } = ctx;
	return startServer(
		root,
		"/cache",
		(event) => {
			if (event.msg === "translator.request")
				result.requests.push({
					step: ctx.step,
					input: event.inputLength,
					output: event.outputLength,
				});
		},
		entry,
	);
}
async function run(browser, root, result, fn, step, offline = false) {
	const ctx = { step, root, result, errors: [] };
	const entry = `scripts/e2e/p6/${offline ? "offline" : "server"}.mjs`;
	const server = start(ctx, entry);
	const page = await browser.newPage({
		viewport: { width: 1620, height: 1000 },
	});
	ctx.page = page;
	page.setDefaultTimeout(6500);
	observe(page, ctx);
	try {
		await page.goto((await server.ready).href);
		await click(page, "布局预设");
		await click(page, "双语四栏");
		await wait(() => ctx.frame?.stage === "converged");
		await fn(ctx);
		assert.deepEqual(ctx.errors, []);
	} catch (e) {
		await shot(page, "failure");
		console.error(
			"step",
			ctx.step,
			ctx.progress,
			ctx.errors,
			await page
				.locator(".bilingual")
				.innerText({ timeout: 300 })
				.catch(() => null),
		);
		throw e;
	} finally {
		await page.close();
		await server.close();
	}
}
async function sync(ctx) {
	await diagnostics(ctx);
	await resume(ctx);
	const old = await baseline(ctx.root);
	await word(ctx);
	await protectedEdit(ctx);
	await glossary(ctx);
	await reverse(ctx);
	await conflict(ctx);
	await pinned(ctx);
	await restore(ctx, old);
	await structural(ctx);
}
export async function bilingualAcceptance(browser) {
	await mkdir("out/r/p6", { recursive: true });
	const root = await mkdtemp("/tmp/leaf-p6-browser-");
	const result = { patches: {}, requests: [] };
	try {
		await preparePaper(root);
		await run(browser, root, result, cancel, 1);
		await run(browser, root, result, sync, 1);
		await run(browser, root, result, unavailable, 9, true);
		await run(browser, root, result, failures, 9);
		await run(browser, root, result, paired, 12);
		const second = await mkdtemp("/tmp/leaf-p6-draft-");
		try {
			await preparePaper(second);
			await writeFile(`${second}/draft.tex`, "");
			await run(browser, second, result, draft, 10);
		} finally {
			await rm(second, { recursive: true, force: true });
		}
		result.passed = true;
	} finally {
		await writeFile(
			"out/r/p6/acceptance.json",
			JSON.stringify(result, null, 2),
		);
		await rm(root, { recursive: true, force: true });
	}
}
if (import.meta.main) {
	const browser = await chromium.launch({
		executablePath: "/usr/bin/chromium",
		args: ["--no-sandbox"],
	});
	try {
		await bilingualAcceptance(browser);
	} finally {
		await browser.close();
	}
}
