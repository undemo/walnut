import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { openClient } from "../e2e/browser.mjs";
import { chapter, desktop, observe, startServer } from "../e2e/session.mjs";
import { typing } from "../e2e/typing.mjs";
import { breakdown, observeStages } from "./instrument.mjs";

const [profile, density, round] = process.argv.slice(2),
	scale = Number(density);
const dir = join("out/p3/p2/latency", profile),
	project = await mkdtemp("/tmp/leaf-latency-");
const host = process.env.BROWSER_HOST;
await mkdir(dir, { recursive: true });
await cp("fixtures/zh-thesis", project, { recursive: true });
const server = startServer(project, "/cache");
try {
	const response = await fetch(`${host}/launch`);
	assert.ok(response.ok);
	const browser = await chromium.connect(await response.text());
	try {
		const context = await browser.newContext({
			viewport: desktop,
			deviceScaleFactor: scale,
		});
		let network;
		const page = await openClient(
			context,
			await server.ready,
			async (page) => {
				network = observe(page);
				await page.addInitScript(observeStages);
			},
			scale,
		);
		await page.waitForFunction(
			() => trace.frames.at(-1)?.stage === "converged",
		);
		const source = await readFile(join(project, chapter), "utf8");
		const samples = await typing(page, source, network, async () => {});
		const stages = await page.evaluate(breakdown, samples.switched);
		assert.deepEqual(network.errors, []);
		await writeFile(
			join(dir, `${scale}x-${round}.json`),
			JSON.stringify({ profile, scale, round, samples, stages }, null, 2),
		);
	} finally {
		await browser.close();
		await fetch(`${host}/close`);
	}
} finally {
	await server.close();
	await rm(project, { recursive: true, force: true });
}
