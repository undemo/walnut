import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import { desktop, startServer } from "../session.mjs";

const frozen = JSON.parse(
	await readFile(new URL("regions.json", import.meta.url), "utf8"),
).regions;
export const region = (id) => frozen.find((r) => r.id === id);
export function observeLocation() {
	const s = { frames: [], replies: [] };
	window.syncTrace = s;
	const requests = new Map();
	window.WebSocket = class extends WebSocket {
		send(raw) {
			const { id, method } = JSON.parse(raw);
			if (id !== undefined) requests.set(id, method);
			return super.send(raw);
		}
		constructor(...args) {
			super(...args);
			this.addEventListener("message", ({ data }) => {
				const m = JSON.parse(data),
					method = requests.get(m.id);
				if (m.method === "preview.frame") s.frames.push(m.params);
				if (method === "preview.current" && m.result) s.frames.push(m.result);
				if (method?.startsWith("sync."))
					s.replies.push({
						id: m.id,
						method,
						result: m.result,
						error: m.error,
					});
				requests.delete(m.id);
			});
		}
	};
}
export async function session(browser, project, scale = 2, install) {
	const server = startServer(project, "/cache");
	const context = await browser.newContext({
		viewport: desktop,
		deviceScaleFactor: scale,
	});
	try {
		const page = await context.newPage();
		page.setDefaultTimeout(10000);
		const errors = [];
		page.on("pageerror", (e) => errors.push(e.message));
		await page.addInitScript(observeLocation);
		const extra = await install?.(page);
		await page.addInitScript(() =>
			localStorage.setItem(
				"walnut.preferences",
				JSON.stringify({ follow: false }),
			),
		);
		await page.goto((await server.ready).href);
		await ready(page);
		await decoded(page, scale);
		return {
			page,
			extra,
			async close() {
				await context.close();
				await server.close();
				assert.deepEqual(errors, []);
			},
		};
	} catch (e) {
		await context.close();
		await server.close();
		throw e;
	}
}
async function decoded(page, scale) {
	await page.waitForFunction(
		(scale) => {
			const f = syncTrace.frames.at(-1);
			return (
				f?.pages.length &&
				f.pages.every((p) => {
					const im = document.querySelector(`img[data-page="${p.index}"]`);
					return (
						im?.dataset.hash === p.hash &&
						Math.abs(im.naturalWidth - p.width * scale) < 3
					);
				})
			);
		},
		scale,
		{ timeout: 45000 },
	);
}
export const frame = (page) => page.evaluate(() => syncTrace.frames.at(-1));
export async function ready(page, min = 0) {
	await page.waitForFunction(
		(n) => {
			const f = syncTrace.frames.at(-1);
			return f?.revision >= n && f.syncState === "ready";
		},
		min,
		{ timeout: 40000 },
	);
}
export async function shot(page, name) {
	await mkdir("out/r/p3/browser", { recursive: true });
	await page.screenshot({
		path: `out/r/p3/browser/${name}.png`,
		scale: "css",
	});
}
export async function geometry(page, r) {
	return page.evaluate(({ page: n, rect }) => {
		const p = syncTrace.frames.at(-1).pages[n - 1],
			img = document.querySelector(`img[data-page="${n}"]`),
			viewer = img.closest(".pages");
		const vr = viewer.getBoundingClientRect(),
			b = img.getBoundingClientRect();
		viewer.scrollTop +=
			b.top +
			((rect.y + rect.height / 2) * b.height) / p.height -
			(vr.top + vr.height / 2);
		const box = img.getBoundingClientRect();
		return {
			x: box.x + (rect.x * box.width) / p.width,
			y: box.y + (rect.y * box.height) / p.height,
			w: (rect.width * box.width) / p.width,
			h: (rect.height * box.height) / p.height,
		};
	}, r);
}
export async function tap(page, g) {
	await page.keyboard.down("Alt");
	try {
		await page.mouse.click(g.x + g.w / 2, g.y + g.h / 2);
	} finally {
		await page.keyboard.up("Alt");
	}
}
export async function boxMode(page) {
	const toggle = page.getByRole("button", { name: "框选", exact: true });
	if ((await toggle.getAttribute("aria-pressed")) !== "true")
		await toggle.click();
}
export async function drag(page, r) {
	const g = await geometry(page, r);
	await page.mouse.move(g.x, g.y);
	await page.mouse.down();
	await page.mouse.move(g.x + g.w, g.y + g.h, { steps: 2 });
	await page.mouse.up();
}
export const notice = (p, msg) =>
	p.getByText(msg, { exact: true }).first().waitFor();
export async function caret(page, path, line) {
	await page.waitForFunction(
		({ path, line }) =>
			document.querySelector(".original")?.dataset.path === path &&
			Number(
				document.querySelector(".cm-lineNumbers .cm-activeLineGutter")
					?.textContent,
			) === line &&
			document.activeElement?.classList.contains("cm-content"),
		{ path, line },
	);
}
export async function flash(page, n) {
	await page.locator(`[data-sheet="${n}"] .pdf-flash`).waitFor();
	return await page.locator(`[data-sheet="${n}"] .pdf-flash`).evaluate((el) => {
		const r = el.getBoundingClientRect(),
			v = el.closest(".pages").getBoundingClientRect();
		if (r.bottom < v.top || r.top > v.bottom || !el.getAnimations().length)
			throw Error("高亮不在预览视口内");
		return {
			x: r.x,
			y: r.y,
			width: r.width,
			height: r.height,
			pdfHeight:
				(r.height *
					el.parentElement.querySelector("img").getAttribute("height")) /
				el.parentElement.getBoundingClientRect().height,
			hash: el.parentElement.querySelector("img").dataset.hash,
		};
	});
}
export async function inspect(page) {
	if (!(await page.locator("footer .drawer ol").isVisible()))
		await page.getByText("调试", { exact: true }).click();
	const title = page.getByText("定位", { exact: true });
	if (!(await title.evaluate((el) => el.parentElement.open)))
		await title.click();
}
export async function quotes(page, expected) {
	await inspect(page);
	await page.waitForFunction(
		(exp) =>
			JSON.stringify(
				[...document.querySelectorAll(".inspector blockquote")].map(
					(el) => el.textContent,
				),
			) === JSON.stringify(exp),
		expected,
	);
	return page.locator(".inspector article").evaluateAll((els) =>
		els.map((el) => ({
			id: el.dataset.block,
			pathLine: el.querySelector("button").textContent,
			quote: el.querySelector("blockquote").textContent,
			confidence: el.querySelector("small").textContent,
		})),
	);
}
export async function selection(page, expected) {
	await page.locator(".original .cm-content").focus();
	await page.waitForFunction((s) => getSelection()?.toString() === s, expected);
}
