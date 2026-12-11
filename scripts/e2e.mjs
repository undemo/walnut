import assert from "node:assert/strict";
import {
	cp,
	mkdir,
	mkdtemp,
	readFile,
	rename,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import {
	checkDiagnostic,
	checkEdit,
	checkNarrowPreview,
	openPaper,
} from "./e2e/preview.mjs";
import {
	chapter,
	checkAccess,
	desktop,
	observe,
	openChapter,
	output,
	screenshot,
	startServer,
} from "./e2e/session.mjs";

const marker = join(output, "host-save-path");

async function checkHostSave(page, project) {
	await page.locator(".cm-content").click();
	await page.keyboard.press("Control+Home");
	await writeFile(`${marker}.tmp`, `${join(project, chapter)}\n`);
	await rename(`${marker}.tmp`, marker);
	console.log("请在第二个 macOS 宿主机终端运行 scripts/e2e-host-edit.sh");
	await page.waitForFunction(
		() =>
			document
				.querySelector(".cm-content")
				?.textContent.includes("P1-HOST-EDITOR"),
		null,
		{ timeout: 120000 },
	);
	await screenshot(page, "04-host-edit");
}
async function checkTabs(page, other, url) {
	await other.goto(url.href);
	await openChapter(other);
	await other.waitForFunction(() =>
		document
			.querySelector(".cm-content")
			?.textContent.includes("P1-HOST-EDITOR"),
	);
	await page.locator(".cm-content").click();
	await page.keyboard.press("Control+Home");
	await page.keyboard.insertText("% P1-TWO-TABS ");
	await other.waitForFunction(() =>
		document.querySelector(".cm-content")?.textContent.includes("P1-TWO-TABS"),
	);
	await screenshot(other, "05-second-tab");
}
async function run(browser, project, cache) {
	const context = await browser.newContext({
		viewport: desktop,
		deviceScaleFactor: 2,
	});
	const page = await context.newPage(),
		trace = observe(page);
	const source = await readFile(join(project, chapter), "utf8");
	const server = startServer(project, cache);
	try {
		const url = await server.ready;
		const cold = await openPaper(page, url, server.started, trace);
		const layout = await checkNarrowPreview(page);
		const edit = await checkEdit(page, source, trace);
		const diagnostic = await checkDiagnostic(page, source, trace);
		await checkHostSave(page, project);
		const other = await context.newPage();
		await checkTabs(page, other, url);
		const access = await checkAccess(other, url);
		assert.deepEqual(trace.errors, []);
		return {
			...cold,
			...edit,
			layout,
			diagnostic,
			externalSync: true,
			twoTabs: true,
			...access,
		};
	} finally {
		await server.close();
	}
}
await mkdir(output, { recursive: true });
await rm(marker, { force: true });
const project = await mkdtemp(join(output, "paper-"));
const cache = await mkdtemp(join(tmpdir(), "leaf-cold-"));
try {
	await cp("fixtures/zh-thesis", project, { recursive: true });
	const browser = await chromium.launch({
		executablePath: "/usr/bin/chromium",
		args: ["--no-sandbox"],
	});
	try {
		const result = await run(browser, project, cache);
		await writeFile(
			join(output, "acceptance.json"),
			`${JSON.stringify(result, null, 2)}\n`,
		);
		console.log(result);
	} finally {
		await browser.close();
	}
} finally {
	await rm(project, { recursive: true, force: true });
	await rm(cache, { recursive: true, force: true });
	await rm(marker, { force: true });
}
