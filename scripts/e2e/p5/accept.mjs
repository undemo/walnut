import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import {
	hashes,
	openClient,
	revision,
	selectFile,
	settle,
	visible,
	waitUntil,
} from "../browser.mjs";
import { observeLocation } from "../p3/ui.mjs";
import { button, git, text } from "../p4/steps.mjs";
import { chapter, desktop, startServer } from "../session.mjs";
import {
	accept,
	attach,
	box,
	cards,
	conflict,
	create,
	first,
	manual,
	question,
	replace,
	second,
	send,
	shot,
	tab,
	trial,
} from "./steps.mjs";

function observe(page, events) {
	page.setDefaultTimeout(9000);
	page.on("pageerror", (e) => events.errors.push(e.message));
	page.on("websocket", (socket) => {
		socket.on("framesent", ({ payload }) => {
			if (JSON.parse(payload).method === "agent.selection") events.selections++;
		});
		socket.on("framereceived", ({ payload }) => {
			const { method, params } = JSON.parse(payload);
			if (method === "history.changed" && params.entry?.source === "agent")
				events.snapshots.push(params.entry.id);
			if (method === "agent.event") {
				const { event } = params;
				if (event.type === "text") events.deltas++;
				if (event.type === "end") events.usage.push(event.usage);
			}
		});
	});
	return page.addInitScript(observeLocation);
}

async function reopen({ page }) {
	await selectFile(page, chapter);
	await tab(page);
	const sessions = page.getByLabel("会话", { exact: true });
	await cards(page, "proposed").waitFor();
	assert.equal(await sessions.locator("option").count(), 2);
	await sessions.selectOption({ index: 1 });
	await cards(page, "accepted").waitFor();
	await cards(page, "conflicted").waitFor();
	assert.equal(await page.locator(".exchange[aria-busy=false]").count(), 2);
	await shot(page, "06-past");
	await sessions.selectOption({ index: 0 });
	await page.getByText("第三章讲了什么", { exact: true }).waitFor();
	await page.locator(".answer").filter({ hasText: "横向布点" }).waitFor();
	await cards(page, "proposed").locator(".path").click();
	await page.locator(".agent-mark").filter({ hasText: first }).waitFor();
	assert.equal(await page.locator(".tool-log details summary").count(), 3);
	await shot(page, "06-reopened");
	return {
		sessions: 2,
		status: ["accepted", "conflicted", "proposed"],
		highlight: first,
	};
}

async function stop(ctx) {
	const { page, context, url } = ctx;
	const observer = await openClient(context, url);
	try {
		await tab(observer);
		await cards(observer, "proposed").waitFor();
		await page.bringToFront();
		await attach(ctx, second);
		await send(page, "先改这一处，再检查下一句并提出修改", false);
		await cards(page, "proposed").nth(1).waitFor();
		await page.locator(".answer").filter({ hasText: "接下来" }).waitFor();
		await button(page, "停止").click();
		for (const p of [page, observer]) {
			await p.getByText("已停止生成", { exact: true }).waitFor();
			assert.equal(await cards(p, "proposed").count(), 2);
		}
		await shot(page, "07-stopped");
		await observer
			.getByLabel("会话", { exact: true })
			.selectOption({ index: 1 });
		await cards(observer, "accepted").waitFor();
		assert.equal(
			await observer.getByText("已停止生成", { exact: true }).count(),
			0,
		);
		return { stoppedTabs: 2, pending: 2, isolated: true };
	} finally {
		await observer.close();
	}
}

async function refuse({ page, root, events }) {
	const source = await text(root),
		rev = await revision(page);
	const snapshots = events.snapshots.length;
	for (let n = 0; n < 2; n++) {
		await trial(page, false);
		await tab(page);
		await cards(page, "rejected").nth(n).waitFor();
	}
	await page.locator(".agent-mark").waitFor({ state: "detached" });
	assert.equal(await button(page, "接受").count(), 0);
	assert.equal(await revision(page), rev);
	assert.equal(events.snapshots.length, snapshots);
	assert.equal(await text(root), source);
	await page.reload();
	await selectFile(page, chapter);
	await tab(page);
	await cards(page, "rejected").nth(1).waitFor();
	await cards(page, "rejected").last().scrollIntoViewIfNeeded();
	await shot(page, "08-rejected");
	return { rejected: 2, unchanged: true, afterReload: true };
}

async function batch(ctx) {
	const { page, root, events } = ctx;
	for (const quote of [first, second]) {
		await attach(ctx, quote);
		await send(page, "请精简这一处");
	}
	const proposed = cards(page, "proposed");
	assert.equal(await proposed.count(), 2);
	await button(proposed.nth(1), "原位试读").click();
	const after = await page.locator(".original .trial .new").textContent();
	await page.keyboard.press("Escape");
	await tab(page);
	await visible(page, 10);
	const source = await manual(ctx, first, "排水泵运转引起的振动");
	const rev = await revision(page);
	const snapshots = events.snapshots.length;
	const before = (await hashes(page))[9];
	await button(page, "全部接受（2）").click();
	await cards(page, "conflicted").waitFor();
	await cards(page, "accepted").waitFor();
	await settle(page, rev + 1);
	assert.equal(events.snapshots.length, snapshots + 1);
	assert.equal(await text(root), replace(source, second, after));
	assert.equal(await proposed.count(), 0);
	await waitUntil(async () => (await hashes(page))[9] !== before);
	await cards(page, "accepted").scrollIntoViewIfNeeded();
	await shot(page, "09-batch");
	return {
		status: ["conflicted", "accepted"],
		snapshot: events.snapshots.at(-1),
		revision: rev + 1,
	};
}

async function references(ctx) {
	const { page } = ctx;
	const answer = page.locator(".answer");
	await answer.locator("strong").getByText("横向布点").waitFor();
	await answer.locator("table").waitFor();
	await answer
		.locator('span[title="引用目标不存在或已失效"]')
		.filter({ hasText: "已失效" })
		.waitFor();
	await button(answer, "岸边采样").click();
	await page.waitForFunction(() =>
		getSelection().toString().includes("靠岸容易作业"),
	);
	const flash = page.locator(".pdf-flash").first();
	await flash.waitFor();
	const sheet = await flash.evaluate(
		(el) => el.closest(".sheet").dataset.sheet,
	);
	assert.equal(sheet, "6");
	await shot(page, "10-reference");
	await page.keyboard.press("Escape");
	await selectFile(page, chapter);
	await tab(page);
	await button(answer, "sections/study3.tex").click();
	await page.locator('.original[data-path="sections/study3.tex"]').waitFor();
	await checkImage(page, answer);
	return sheet;
}
async function checkImage(page, answer) {
	const image = answer.getByRole("link", { name: "figures/profile.png" });
	const [popup] = await Promise.all([
		page.waitForEvent("popup"),
		image.click(),
	]);
	await popup.waitForFunction(() => document.images[0]?.naturalWidth > 0);
	await popup.close();
}
async function prepareRestart(ctx) {
	const { page } = ctx;
	await page.keyboard.press("Escape");
	await selectFile(page, chapter);
	await tab(page);
	await attach(ctx, first);
	await send(page, "修改措辞");
	await cards(page, "proposed").waitFor();
}
async function initial(ctx, steps) {
	steps[1] = await create(ctx);
	steps[2] = await box(ctx);
	steps[3] = await accept(ctx, steps[2]);
	steps[4] = await conflict(ctx);
	steps[5] = await question(ctx);
	steps[10] = {
		sheet: await references(ctx),
		file: "sections/study3.tex",
		image: "figures/profile.png",
		lost: true,
	};
	await prepareRestart(ctx);
}
async function run(browser, root, result, restart) {
	const record = (data) => {
		if (data.step) result.requests.push(data);
	};
	const server = startServer(
		root,
		"/cache",
		record,
		"scripts/e2e/p5/server.mjs",
	);
	const context = await browser.newContext({
		viewport: desktop,
		deviceScaleFactor: 2,
	});
	let page;
	try {
		const { steps, events } = result;
		const url = await server.ready;
		page = await openClient(context, url, (p) => observe(p, events));
		const ctx = { page, root, events, context, url };
		if (!restart) await initial(ctx, steps);
		else {
			steps[6] = await reopen(ctx);
			steps[7] = await stop(ctx);
			steps[8] = await refuse(ctx);
			steps[9] = await batch(ctx);
		}
		assert.deepEqual(events.errors, []);
	} catch (e) {
		if (page) await shot(page, "failure");
		throw e;
	} finally {
		await context.close();
		await server.close();
	}
}
export async function agentAcceptance(browser) {
	await mkdir("out/r/p5", { recursive: true });
	const root = await mkdtemp("/tmp/leaf-p5-browser-");
	const result = {
		steps: {},
		requests: [],
		events: { selections: 0, errors: [], snapshots: [], deltas: 0, usage: [] },
		passed: false,
	};
	try {
		await cp("fixtures/zh-thesis", root, { recursive: true });
		git(root, "init", "-q");
		await run(browser, root, result, false);
		await run(browser, root, result, true);
		result.passed = true;
	} finally {
		await writeFile(
			"out/r/p5/acceptance.json",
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
		await agentAcceptance(browser);
	} finally {
		await browser.close();
	}
}
