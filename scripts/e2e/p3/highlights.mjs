import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { selectFile, visible } from "../browser.mjs";
import { shot } from "./ui.mjs";

async function jump(page, line, column = 0, extend = 0) {
	await page.locator(".pdf-flash").first().waitFor({ state: "detached" });
	await page.keyboard.press("Control+Alt+g");
	const field = page.locator('input[name="line"]');
	await field.fill(`${line}:${column}`);
	await field.press("Enter");
	for (let i = 0; i < extend; i++)
		await page.keyboard.press("Shift+ArrowRight");
	await visible(page, 5);
	await page.keyboard.press("Alt+Enter");
	const boxes = page.locator(".pdf-flash");
	await boxes.first().waitFor();
	return boxes.evaluateAll((els) =>
		els.map((el, i) => {
			const sheet = el.closest(".sheet"),
				image = sheet.querySelector("img");
			const n = Number(sheet.dataset.sheet),
				p = syncTrace.frames.at(-1).pages[n - 1];
			const b = el.getBoundingClientRect(),
				r = image.getBoundingClientRect();
			const v = el.closest(".pages").getBoundingClientRect();
			if (!i && (b.bottom < v.top || b.top > v.bottom))
				throw Error("未滚到首框");
			if (!el.getAnimations().length || image.dataset.hash !== p.hash)
				throw Error("高亮与当前页不符");
			return {
				page: n,
				x: Math.round(((b.left - r.left) * p.width) / r.width),
				y: Math.round(((b.top - r.top) * p.height) / r.height),
				height: Math.round((b.height * p.height) / r.height),
				width: Math.round((b.width * p.width) / r.width),
			};
		}),
	);
}

/** Check the actual boxes in PDF points on a private copy of the IEEE sample. */
export async function highlights(page, project) {
	const path = "sections/study1.tex";
	await selectFile(page, path);
	const source = await readFile(join(project, path), "utf8");
	const selection = await jump(page, 2, source.split("\n")[1].length - 1, 4);
	assert.equal(selection.length, 1);
	assert.equal(selection[0].height, 57);
	const equation = await jump(page, 12);
	assert.equal(equation.length, 1);
	assert.equal(equation[0].y, 496);
	assert.equal(equation[0].width, 188);
	const columns = await jump(page, 19);
	assert.deepEqual(
		columns.map((b) => b.page),
		[1, 1],
	);
	assert.ok(columns[0].x + columns[0].width < columns[1].x);
	assert.ok(columns[0].y > columns[1].y);
	await shot(page, "01-columns");
	const pages = await jump(page, 32);
	assert.deepEqual(
		pages.map((b) => b.page),
		[1, 2],
	);
	await shot(page, "01-pages");
	return { selection, equation, columns, pages };
}
