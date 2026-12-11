import assert from "node:assert/strict";
import {
	chapter,
	desktop,
	loaded,
	openChapter,
	screenshot,
} from "./session.mjs";

export async function openPaper(page, url, started, trace) {
	await page.goto(url.href);
	await page.waitForFunction(() => document.images[0]?.naturalWidth > 0);
	const firstPixelMs = Math.round(performance.now() - started);
	await loaded(page);
	await screenshot(page, "01-open");
	assert.equal(trace.frames.length, 1);
	assert.equal(trace.images.length, 20);
	assert.ok(trace.images.every((image) => image.scale === 2));
	return {
		coldFrameMs: Math.round(trace.frames[0].at - started),
		firstPixelMs,
	};
}

/** Verify actual layout bounds and the resolution of the decoded PNG. */
export async function checkNarrowPreview(page) {
	await page.setViewportSize({ width: 600, height: 850 });
	const layout = await page.evaluate(() => {
		const image = document.images[0],
			preview = document.querySelector(".pages");
		const bounds = image.getBoundingClientRect(),
			panel = preview.getBoundingClientRect();
		return {
			viewport: innerWidth,
			documentWidth: document.documentElement.scrollWidth,
			panelRight: panel.right,
			imageLeft: bounds.left,
			imageRight: bounds.right,
			panelLeft: panel.left,
			width: bounds.width,
			height: bounds.height,
			sourceWidth: image.naturalWidth,
			sourceHeight: image.naturalHeight,
			pdfWidth: Number(image.getAttribute("width")),
			dpr: devicePixelRatio,
		};
	});
	assert.equal(layout.documentWidth, layout.viewport);
	assert.ok(
		layout.imageLeft >= layout.panelLeft &&
			layout.imageRight <= layout.panelRight &&
			layout.panelRight <= layout.viewport,
	);
	assert.ok(Math.abs(layout.sourceWidth - layout.pdfWidth * 2) <= 1);
	assert.ok(
		Math.abs(
			layout.height - (layout.width * layout.sourceHeight) / layout.sourceWidth,
		) < 1,
	);
	await screenshot(page, "01-narrow");
	await page.setViewportSize(desktop);
	return layout;
}

async function selectEdit(page, source) {
	await openChapter(page);
	await page.locator(".cm-content").click();
	await page.keyboard.press("Control+Alt+g");
	const lines = source.split("\n"),
		line = lines.findIndex((text) => text.includes("H22cA"));
	const column = lines[line].indexOf("值得调整仪器");
	assert.ok(column >= 0);
	const field = page.locator('input[name="line"]');
	await field.fill(`${line + 1}:${column}`);
	await field.press("Enter");
	await page.keyboard.press("Shift+ArrowRight");
	await page.keyboard.press("Shift+ArrowRight");
	assert.equal(await page.evaluate(() => getSelection().toString()), "值得");
}
export async function checkEdit(page, source, trace) {
	await selectEdit(page, source);
	const previous = trace.frames.at(-1);
	const firstRequest = trace.images.length,
		start = performance.now();
	await page.keyboard.insertText("需要");
	await page
		.getByText(`预览 #${previous.revision + 1}`, { exact: true })
		.waitFor();
	const next = trace.frames.at(-1),
		editFrameMs = Math.round(next.at - start);
	await loaded(page);
	const editPixelMs = Math.round(performance.now() - start);
	const changed = next.pages
		.filter((p, i) => p.hash !== previous.pages[i].hash)
		.map((p) => p.index);
	const downloads = trace.images.slice(firstRequest);
	assert.deepEqual(changed, [10]);
	assert.deepEqual(downloads, [
		{ path: `/pages/${next.pages[9].hash}.png`, scale: 2 },
	]);
	await page.locator('[data-page="10"]').scrollIntoViewIfNeeded();
	const debug = page.getByText("调试记录", { exact: true });
	await debug.click();
	await screenshot(page, "02-one-page");
	await debug.click();
	return { editFrameMs, editPixelMs, changed, downloads };
}
async function replaceSource(page, text) {
	await page.locator(".cm-content").click();
	await page.keyboard.press("Control+a");
	await page.keyboard.insertText(text);
}
export async function checkDiagnostic(page, source, trace) {
	const edited = source.replace(/(H22cA[^\n]*?)值得调整仪器/, "$1需要调整仪器");
	await replaceSource(page, edited.replace("H22cA}", "H22cA"));
	const button = page.locator("footer button").first();
	await button.waitFor();
	const diagnostic = trace.frames.at(-1).diagnostics[0];
	assert.equal(diagnostic.path, chapter);
	assert.equal(diagnostic.line, 28);
	await page.getByTitle("main.tex", { exact: true }).click();
	await button.click();
	await page.waitForFunction(
		({ path, line }) =>
			document.querySelector(".columns>section h2")?.textContent === path &&
			document.querySelector(".cm-lineNumbers .cm-activeLineGutter")
				?.textContent === String(line),
		diagnostic,
	);
	await screenshot(page, "03-diagnostic");
	await replaceSource(page, edited);
	await button.waitFor({ state: "detached" });
	assert.deepEqual(trace.frames.at(-1).diagnostics, []);
	return diagnostic;
}
