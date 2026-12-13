import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { go, selectFile, visible } from "../browser.mjs";
import { chapter } from "../session.mjs";
import { frame, geometry, ready, region, session, tap } from "./ui.mjs";

function installTarget() {
	window.visibleJump = (kind, old) => {
		if (kind === "back") {
			const line = document.querySelector(
				".cm-lineNumbers .cm-activeLineGutter",
			);
			if (
				Number(line?.textContent) !== 28 ||
				!document.activeElement.matches(".cm-content") ||
				document.querySelector(".editor").parentElement.querySelector("h2")
					.textContent !== "sections/study4.tex"
			)
				return;
			const r = getSelection().getRangeAt(0).getBoundingClientRect(),
				v = document.querySelector(".cm-scroller").getBoundingClientRect();
			if (r.bottom >= v.top && r.top <= v.bottom) return r;
		} else {
			const el = document.querySelector('[data-sheet="10"] .pdf-flash');
			if (!el || el === old || !el.getAnimations().length) return;
			const r = el.getBoundingClientRect(),
				v = el.closest(".pages").getBoundingClientRect();
			if (r.bottom >= v.top && r.top <= v.bottom) return r;
		}
	};
}
function monitor() {
	window.measureJump = (kind, base) => {
		const old = document.querySelector(".pdf-flash"),
			event = kind === "back" ? "pointerup" : "keydown";
		window.jumpSample = null;
		function start(e) {
			if (!e.altKey || (event === "keydown" && e.key !== "Enter")) return;
			window.removeEventListener(event, start, true);
			const f = syncTrace.frames.at(-1),
				timestamp = e.timeStamp;
			const check = () => {
				const r = window.visibleJump(kind, old);
				if (r)
					window.jumpSample = {
						ms: performance.now() - timestamp,
						kind,
						base,
						inputRevision: f.revision,
						inputState: f.syncState,
						endRevision: syncTrace.frames.at(-1).revision,
						endStage: syncTrace.frames.at(-1).stage,
						endState: syncTrace.frames.at(-1).syncState,
						x: r.x,
						y: r.y,
					};
				else if (performance.now() - timestamp < 8000)
					requestAnimationFrame(check);
			};
			requestAnimationFrame(check);
		}
		window.addEventListener(event, start, true);
	};
}
async function arm(page, kind, base) {
	await page.evaluate(([k, b]) => window.measureJump(k, b), [kind, base]);
}
async function sample(page) {
	return (
		await page.waitForFunction(() => window.jumpSample, undefined, {
			timeout: 10000,
		})
	).jsonValue();
}
async function one(page, source, add) {
	const base = (await frame(page)).revision;
	await selectFile(page, "main.tex");
	const g = await geometry(page, region("zh-02"));
	await arm(page, "back", base);
	await tap(page, g);
	const back = await sample(page);
	await visible(page, 1);
	await arm(page, "forward", base);
	await page.keyboard.press("Alt+Enter");
	const forward = await sample(page);
	await go(page, source, "H22cA", "\\texttt");
	await visible(page, 1);
	await arm(page, "pending", base);
	if (add) await page.keyboard.insertText("仍");
	else await page.keyboard.press("Backspace");
	await page.keyboard.press("Alt+Enter");
	const pending = await sample(page);
	assert.ok(pending.endRevision > base);
	await ready(page, base + 1);
	return { back, forward, pending };
}
const profile = process.argv[2],
	host = process.env.BROWSER_HOST,
	dir = `out/r/p3/browser/${profile}`;
const project = await mkdtemp("/tmp/leaf-browser-timing-"),
	rows = [];
await cp("fixtures/zh-thesis", project, { recursive: true });
await mkdir(dir, { recursive: true });
try {
	const launch = await fetch(`${host}/launch`);
	assert.ok(launch.ok);
	const b = await chromium.connect(await launch.text());
	try {
		const s = await session(b, project, 2, async (p) => {
			await p.addInitScript(installTarget);
			await p.addInitScript(monitor);
		});
		try {
			for (
				let i = 0;
				i < 40 &&
				rows.filter((r) => r.pending.inputRevision === r.pending.base).length <
					20;
				i++
			)
				rows.push(
					await one(
						s.page,
						await readFile(join(project, chapter), "utf8"),
						i % 2 === 0,
					),
				);
			const summary = {};
			for (const key of ["back", "forward", "pending"]) {
				const group = rows
					.map((r) => r[key])
					.filter((r) => key !== "pending" || r.inputRevision === r.base);
				assert.ok(group.length >= 20);
				const sorted = group
					.slice(0, 20)
					.map((r) => r.ms)
					.sort((a, b) => a - b);
				summary[key] = {
					n: sorted.length,
					p50: sorted[Math.ceil(sorted.length * 0.5) - 1],
					p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
				};
			}
			await writeFile(
				join(dir, "timings.json"),
				JSON.stringify({ profile, summary, rows }, null, 2),
			);
		} finally {
			await s.close();
		}
	} finally {
		await b.close();
		await fetch(`${host}/close`);
	}
} finally {
	await rm(project, { recursive: true, force: true });
}
