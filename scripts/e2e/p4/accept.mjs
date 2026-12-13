import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { openClient } from "../browser.mjs";
import { desktop, startServer } from "../session.mjs";
import {
	block,
	concurrent,
	disconnected,
	file,
	holdInput,
	project,
	undo,
} from "./restore.mjs";
import {
	automatic,
	compare,
	initialize,
	milestone,
	other,
	shot,
	text,
} from "./steps.mjs";

function observe(page, events) {
	page.on("download", () => events.errors.push("unexpected download"));
	page.on("pageerror", (e) => events.errors.push(e.message));
	page.on("websocket", (socket) => {
		const restores = new Set();
		socket.on("framesent", ({ payload }) => {
			const m = JSON.parse(payload);
			if (m.method === "doc.save") events.saves.push(m.params.path);
			if (m.method === "history.restore") restores.add(m.id);
		});
		socket.on("framereceived", ({ payload }) => {
			const m = JSON.parse(payload);
			if (m.method === "history.changed" && m.params.entry)
				events.entries.push(m.params.entry);
			if (restores.delete(m.id)) events.results.push(m);
		});
	});
}

async function exercise(ctx, steps, context, url) {
	const { root, page, events } = ctx;
	await page.evaluate(() => {
		window.progress = [];
		new MutationObserver(() => {
			const status = document.querySelector(".history:disabled output");
			if (status && !progress.includes(status.textContent))
				progress.push(status.textContent);
		}).observe(document.body, { childList: true, subtree: true });
	});
	steps[1] = await initialize(ctx);
	steps[2] = await automatic(ctx);
	const { id } = steps[2],
		original = await text(root);
	steps[3] = await milestone(ctx);
	ctx.gate = {};
	ctx.second = await openClient(context, url, (p) => {
		p.on("pageerror", (e) => events.errors.push(e.message));
		return holdInput(p, ctx.gate);
	});
	steps[4] = await compare(ctx, id);
	const previous = await text(root),
		otherText = await text(root, other);
	steps[5] = await block(ctx);
	steps[6] = await undo(ctx, previous, otherText);
	steps[7] = await file(ctx, id, original, otherText);
	steps[8] = await project(ctx, id);
	events.concurrent = await concurrent(ctx, id, original);
	events.timeline = await timeline(page, events);
	events.saveFailure = await disconnected(ctx);
	assert.deepEqual(events.errors, []);
	events.busy = await page.evaluate(() => progress);
	for (const label of ["正在创建里程碑…", "正在回滚…"])
		assert.ok(events.busy.includes(label));
}

async function timeline(page, events) {
	const groups = page.locator(".automatic");
	await page.locator(".timeline>.automatic:first-child").waitFor();
	const first = groups.first();
	const count = await first.locator("[data-source=idle]").count();
	assert.ok(count >= 2);
	assert.equal(
		await first.locator("summary").innerText(),
		`另有 ${count} 个自动保存版本`,
	);
	if (await first.evaluate((el) => el.open))
		await first.locator("summary").click();
	await page.locator(".new-version").click();
	await page.getByLabel("里程碑名称").fill("二稿");
	await page.getByRole("button", { name: "创建里程碑" }).click();
	await page.getByText("里程碑 · 二稿", { exact: true }).waitFor();
	await page.locator('.history[aria-busy="false"]').waitFor();
	await page.locator(".milestone + .automatic + .milestone").waitFor();
	assert.doesNotMatch(
		await page.locator(".history").textContent(),
		/回滚前|回滚后|里程碑前|自动快照/,
	);
	assert.ok(events.entries.every((e) => ["idle", "user"].includes(e.source)));
	for (const summary of await page.locator(".automatic[open] summary").all())
		await summary.click();
	await shot(page, "10-collapsed");
	await first.locator("summary").click();
	await first.locator("[data-entry]").first().waitFor();
	await shot(page, "11-expanded");
	return {
		count,
		internalHidden: true,
		editDismissed: true,
		betweenMilestones: true,
	};
}
async function browserContext(browser) {
	const context = await browser.newContext({
		viewport: desktop,
		deviceScaleFactor: 2,
	});
	context.setDefaultTimeout(12000);
	await context.addInitScript(() => {
		window.shortcuts = [];
		window.addEventListener(
			"keydown",
			(e) => {
				if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s")
					setTimeout(() => window.shortcuts.push(e.defaultPrevented), 0);
			},
			true,
		);
	});
	return context;
}

export async function historyAcceptance(browser) {
	await mkdir("out/r/p4/review", { recursive: true });
	const root = await mkdtemp("/tmp/leaf-p4-browser-");
	await cp("fixtures/zh-thesis", root, { recursive: true });
	await writeFile(join(root, "old.txt"), "旧文件");

	const events = { saves: [], entries: [], results: [], errors: [] };
	const result = { passed: false, steps: {}, events };
	const server = startServer(
		root,
		"/cache",
		undefined,
		"scripts/history/server.mjs",
	);
	const context = await browserContext(browser);
	let page;
	try {
		const url = await server.ready;
		page = await openClient(context, url, (p) => observe(p, events));
		const source = await text(root);
		await exercise({ page, root, source, events }, result.steps, context, url);
		result.passed = true;
	} catch (e) {
		if (page) {
			await shot(page, "failure");
			console.error((await page.locator("nav").innerText()).slice(0, 1100));
		}
		throw e;
	} finally {
		await writeFile(
			"out/r/p4/acceptance.json",
			JSON.stringify(result, null, 2),
		);
		await context.close();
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
		await historyAcceptance(browser);
	} finally {
		await browser.close();
	}
}
