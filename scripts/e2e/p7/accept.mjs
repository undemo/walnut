import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { chromium } from "playwright-core";
import { preparePaper } from "../../../packages/server/src/fakeTranslation.ts";
import { observeLocation, ready } from "../p3/ui.mjs";
import { startServer } from "../session.mjs";
import { dual, single } from "./agent.mjs";
import { files } from "./files.mjs";
import { active, shot } from "./steps.mjs";

function observe(ctx) {
	const { page, result } = ctx;
	page.on("websocket", (socket) => {
		let deletion;
		socket.on("framesent", ({ payload }) => {
			const req = JSON.parse(payload);
			if (req.method === "fs.delete") deletion = req.id;
		});
		socket.on("framereceived", ({ payload }) => {
			const msg = JSON.parse(payload);
			if (msg.id === deletion && msg.result?.before)
				ctx.before = msg.result.before;
		});
	});
	page.on("pageerror", (e) => result.errors.push(e.message));
	page.on("console", (m) => {
		if (
			m.type() === "error" &&
			!m.text().includes("415 (Unsupported Media Type)")
		)
			result.errors.push(m.text().split("?")[0]);
	});
	page.on("dialog", async (d) => {
		ctx.dialog = d.message();
		if (ctx.cancel) {
			ctx.cancel = false;
			await d.dismiss();
		} else if (d.type() === "prompt") {
			await d.accept(ctx.prompt);
			ctx.prompt = undefined;
		} else await d.accept();
	});
}
async function run(browser, result, action) {
	const root = await mkdtemp("/tmp/leaf-p7-browser-");
	await preparePaper(root);
	const entry = "scripts/e2e/p7/server.mjs";
	const server = startServer(root, "/cache", undefined, entry);
	const page = await browser.newPage({
		viewport: { width: 1620, height: 1000 },
	});
	const ctx = { root, page, result };
	page.setDefaultTimeout(12000);
	observe(ctx);
	try {
		await page.addInitScript(observeLocation);
		await page.goto((await server.ready).href);
		await active(page, "main.tex");
		await ready(page);
		await page.locator(".pages img").first().waitFor();
		assert.equal(await page.locator("dialog[open]").count(), 0);
		await action(ctx);
		assert.deepEqual(result.errors, []);
	} catch (e) {
		await shot(page, "failure");
		console.error(
			result.errors,
			ctx.dialog,
			(await page.locator("footer").innerText()).slice(0, 500),
		);
		throw e;
	} finally {
		await page.close();
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
}
export async function assetAcceptance(browser) {
	await mkdir("out/r/p7", { recursive: true });
	const result = { uploads: [], restores: [], views: {}, errors: [] };
	try {
		await run(browser, result, single);
		await run(browser, result, dual);
		await run(browser, result, files);
		result.passed = true;
	} finally {
		await writeFile(
			"out/r/p7/acceptance.json",
			JSON.stringify(result, null, 2),
		);
	}
}
if (import.meta.main) {
	const browser = await chromium.launch({
		executablePath: "/usr/bin/chromium",
		args: ["--no-sandbox"],
	});
	try {
		await assetAcceptance(browser);
	} finally {
		await browser.close();
	}
}
