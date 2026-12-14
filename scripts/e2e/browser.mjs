import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { loaded } from "./session.mjs";

function observeBrowser() {
	const trace = {
		frames: [],
		inputs: [],
		paints: [],
		empty: [],
	};
	window.trace = trace;
	const Native = WebSocket;
	window.WebSocket = class extends Native {
		send(data) {
			if (!trace.frames.length) {
				const { method, id } = JSON.parse(data);
				if (method === "preview.current") this.current = id;
			}
			super.send(data);
		}
		constructor(...args) {
			super(...args);
			this.addEventListener("message", ({ data }) => {
				const message = JSON.parse(data);
				if (message.method === "preview.frame")
					trace.frames.push(message.params);
				else if (
					!trace.frames.length &&
					message.id !== undefined &&
					message.id === this.current &&
					message.result
				)
					trace.frames.push(message.result);
			});
		}
	};
	for (const name of ["keydown", "beforeinput"])
		addEventListener(
			name,
			(e) => {
				if (!e.target.closest(".cm-content")) return;
				if (
					name === "keydown"
						? e.key === "Backspace"
						: !e.inputType.startsWith("delete")
				)
					trace.inputs.push(e.timeStamp);
			},
			true,
		);
}
function observePaint() {
	new PerformanceObserver((list) => {
		for (const entry of list.getEntries())
			if (entry.identifier?.startsWith("leaf-page-")) {
				const hash = new URL(entry.url).pathname.split("/").pop().slice(0, -4);
				window.trace.paints.push({
					page: Number(entry.identifier.slice(10)),
					hash,
					time: entry.renderTime,
				});
			}
	}).observe({ type: "element", buffered: true });
}
export async function openClient(context, url, onPage, scale = 2) {
	const page = await context.newPage();
	await page.addInitScript(() => {
		if (!localStorage.getItem("walnut.preferences"))
			localStorage.setItem(
				"walnut.preferences",
				JSON.stringify({ follow: false }),
			);
	});
	await onPage?.(page);
	await page.addInitScript(observeBrowser);
	await page.addInitScript(observePaint);
	await page.goto(url.href);
	await loaded(page);
	await page.waitForFunction(
		(dpi) =>
			Math.abs(
				document.querySelectorAll(".sheet img[data-page]")[0].naturalWidth -
					595.5 * dpi,
			) < 2,
		scale,
	);
	return page;
}
export async function selectFile(page, path) {
	if (!(await page.locator(`[data-file="${path}"]`).isVisible()))
		await page.getByRole("button", { name: "文件", exact: true }).click();
	await page.locator(`[data-file="${path}"]`).click();
	await page.locator(`.original[data-path="${path}"]`).waitFor();
	await page.locator(".cm-content").focus();
}
export async function go(page, source, mark, needle) {
	const lines = source.split("\n"),
		line = lines.findIndex((l) => l.includes(mark)),
		column = lines[line]?.indexOf(needle);
	assert.ok(line >= 0 && column >= 0);
	await page.keyboard.press("Control+Alt+g");
	const field = page.locator('input[name="line"]');
	await field.fill(`${line + 1}:${column}`);
	await field.press("Enter");
}
export async function setText(page, text) {
	await page.locator(".cm-content").focus();
	await page.keyboard.press("Control+a");
	await page.keyboard.insertText(text);
}
export const hashes = (page) =>
	page.evaluate(() =>
		[...document.querySelectorAll(".sheet img[data-page]")].map(
			(i) => i.dataset.hash,
		),
	);
export const revision = (page) =>
	page.evaluate(() => trace.frames.at(-1).revision);
export async function settle(page, id) {
	const handle = await page.waitForFunction(
		(id) =>
			trace.frames.find((f) => f.stage === "converged" && f.revision === id),
		id,
	);
	return handle.jsonValue();
}
export async function visible(page, n) {
	await page
		.locator(`[data-sheet="${n}"]`)
		.evaluate((el) => el.scrollIntoView({ block: "center" }));
}
export async function livePaint(page, id, n, previous) {
	const handle = await page.waitForFunction(
		({ id, n, previous }) => {
			for (const f of trace.frames)
				if (f.revision === id && f.stage === "live") {
					const hash = f.pages[n - 1]?.hash;
					if (hash && hash !== previous) {
						const paint = trace.paints.findLast(
							(p) =>
								p.page === n && p.hash === hash && p.time > trace.inputs.at(-1),
						);
						if (paint) return paint;
					}
				}
		},
		{ id, n, previous },
		{ polling: 10, timeout: 10000 },
	);
	return handle.jsonValue();
}
export async function waitUntil(check) {
	const end = Date.now() + 10000;
	do {
		const value = await check();
		if (value) return value;
		await pause(20);
	} while (Date.now() < end);
	throw Error("等待状态变化超时");
}
