import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { loadavg, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { openClient } from "./e2e/browser.mjs";
import { citations, formulas, syntaxError } from "./e2e/content.mjs";
import { acceptance } from "./e2e/p3/accept.mjs";
import { historyAcceptance } from "./e2e/p4/accept.mjs";
import { git } from "./e2e/p4/steps.mjs";
import { agentAcceptance } from "./e2e/p5/accept.mjs";
import { bilingualAcceptance } from "./e2e/p6/accept.mjs";
import { assetAcceptance } from "./e2e/p7/accept.mjs";
import { checkNarrowPreview } from "./e2e/preview.mjs";
import { walnutAcceptance } from "./e2e/r/accept.mjs";
import { libraryAcceptance } from "./e2e/r/library.mjs";
import { crash, external } from "./e2e/recovery.mjs";
import {
	chapter,
	checkAccess,
	desktop,
	observe,
	output,
	screenshot,
	startServer,
} from "./e2e/session.mjs";
import { typing } from "./e2e/typing.mjs";

async function checkMathAndErrors(page, source, results) {
	results.math = await formulas(page);
	results.errors = [];
	for (const [name, fragment] of [
		["fraction", String.raw`\frac{a}{`],
		["environment", String.raw`\begin{quote}`],
	]) {
		results.errors.push(await syntaxError(page, source, fragment, name));
	}
}
async function verify(browser, project, cache, results) {
	const server = startServer(project, cache);
	const context = await browser.newContext({
		viewport: desktop,
		deviceScaleFactor: 2,
	});
	try {
		const url = await server.ready;
		let network;
		const page = await openClient(context, url, (p) => {
			network = observe(p);
		});
		await page.waitForFunction(
			() => trace.frames.at(-1)?.stage === "converged",
		);
		results.coldConvergedMs = performance.now() - server.started;
		const source = await readFile(join(project, chapter), "utf8");
		results.narrow = await checkNarrowPreview(page);
		await screenshot(page, "01-open");
		results.typing = await typing(page, source, network);
		assert.ok(results.typing.keys.every((k) => k.ms !== null));
		results.citation = await citations(
			page,
			await readFile(join(project, "main.tex"), "utf8"),
			network,
		);
		await checkMathAndErrors(page, source, results);
		results.crash = await crash(page, server.pid, source);
		results.host = await external(page, context, url, server, project);
		assert.deepEqual(network.errors, []);
		results.access = await checkAccess(page, url);
	} finally {
		await context.close();
		await server.close();
	}
}
await mkdir(output, { recursive: true });
const marker = join(output, "host-save-path");
await rm(marker, { force: true });
const project = await mkdtemp(
		join(process.env.LEAF_E2E_DIR ?? tmpdir(), "paper-"),
	),
	cache = await mkdtemp(join(tmpdir(), "leaf-cache-"));
const results = { load: loadavg() };
try {
	await cp("fixtures/zh-thesis", project, { recursive: true });
	git(project, "init", "-q");
	await writeFile(join(project, "formulas.tex"), "");
	const browser = await chromium.launch({
		executablePath: "/usr/bin/chromium",
		args: ["--no-sandbox"],
	});
	try {
		await verify(browser, project, cache, results);
		results.passed = true;
		await acceptance(browser);
		await historyAcceptance(browser);
		await agentAcceptance(browser);
		await bilingualAcceptance(browser);
		await assetAcceptance(browser);
		await walnutAcceptance(browser);
		await libraryAcceptance(browser);
	} finally {
		await browser.close();
	}
} finally {
	await writeFile(
		join(output, "acceptance.json"),
		`${JSON.stringify(results, null, 2)}\n`,
	);
	await Promise.all([
		rm(project, { recursive: true, force: true }),
		rm(cache, { recursive: true, force: true }),
		rm(marker, { force: true }),
	]);
}
