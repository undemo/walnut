import assert from "node:assert/strict";
import { readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	go,
	hashes,
	openClient,
	revision,
	selectFile,
	settle,
	visible,
	waitUntil,
} from "./browser.mjs";
import { chapter, output, screenshot } from "./session.mjs";

async function livePid(parent) {
	const tasks = await readdir(`/proc/${parent}/task`);
	const children = await Promise.all(
		tasks.map((t) =>
			readFile(`/proc/${parent}/task/${t}/children`, "utf8").catch(() => ""),
		),
	);
	const pids = [
		...new Set(children.join(" ").trim().split(/\s+/).filter(Boolean)),
	];
	const matches = await Promise.all(
		pids.map(async (p) => [
			p,
			(await readFile(`/proc/${p}/comm`, "utf8").catch(() => "")).trim(),
		]),
	);
	const engines = matches.filter(([, c]) => c === "texpresso");
	return engines.length === 1 ? Number(engines[0][0]) : undefined;
}
export async function crash(page, parent, source) {
	await selectFile(page, chapter);
	await go(page, source, "H22cA", "值得调整仪器");
	await visible(page, 10);
	const before = await hashes(page),
		rev = await revision(page);
	const old = await waitUntil(() => livePid(parent));
	process.kill(old, "SIGKILL");
	assert.deepEqual(await hashes(page), before);
	await page.keyboard.insertText("仍");
	const fallback = await settle(page, rev + 1);
	assert.deepEqual(fallback.diagnostics, []);
	assert.equal(fallback.pages.length, 20);
	assert.notEqual(fallback.pages[0].hash, before[0]);
	await page.waitForFunction(
		(h) =>
			document.querySelectorAll(".sheet img[data-page]")[9].dataset.hash === h,
		fallback.pages[9].hash,
	);
	await screenshot(page, "07-fallback");
	await page.keyboard.press("Backspace");
	await page.waitForFunction(
		({ id, h }) =>
			trace.frames.some(
				(f) => f.revision === id && f.stage === "live" && f.pages[9].hash === h,
			),
		{ id: rev + 2, h: before[9] },
	);
	await settle(page, rev + 2);
	const next = await waitUntil(() => livePid(parent));
	assert.notEqual(old, next);
	await waitUntil(async () => !(await stat(`/proc/${old}`).catch(() => null)));
	return {
		old,
		next,
		fallbackRevision: fallback.revision,
		recoveredRevision: rev + 2,
	};
}
async function secondTab(page, context, url, path) {
	const other = await openClient(context, url);
	try {
		await selectFile(other, chapter);
		await go(other, await readFile(path, "utf8"), "H22cA", "务必调整仪器");
		await other.waitForFunction(() =>
			document.querySelector(".cm-content").innerText.includes("务必调整仪器"),
		);
		assert.deepEqual(await hashes(other), await hashes(page));
		assert.equal(
			await other.locator("footer details.error .drawer button").count(),
			await page.locator("footer details.error .drawer button").count(),
		);
		await visible(other, 10);
		await screenshot(other, "08-host-save");
	} finally {
		await other.close();
	}
}
async function externalPaint(page, base, hash) {
	const event = await page.waitForFunction(
		({ base, hash }) => {
			const live = trace.frames.find(
				(f) =>
					f.revision > base && f.stage === "live" && f.pages[9]?.hash !== hash,
			);
			const paint = trace.paints.findLast(
				(p) => p.page === 10 && p.hash === live?.pages[9].hash,
			);
			if (paint)
				return {
					time: performance.timeOrigin + paint.time,
					revision: live.revision,
					hash: paint.hash,
				};
		},
		{ base, hash },
		{ polling: 5, timeout: 120000 },
	);
	return event.jsonValue();
}
export async function external(page, context, url, server, project) {
	const before = await hashes(page),
		base = await revision(page),
		group = await waitUntil(() => livePid(server.pid));
	const path = join(project, chapter),
		marker = join(output, "host-save-path");
	await writeFile(`${marker}.tmp`, `${path}\n`);
	await rename(`${marker}.tmp`, marker);
	console.log("请在宿主机第二个终端运行 scripts/e2e-host-edit.sh");
	const painted = await externalPaint(page, base, before[9]),
		same = await livePid(server.pid);
	assert.equal(same, group);
	const saved = (await stat(path)).mtimeMs;
	await settle(page, painted.revision);
	await secondTab(page, context, url, path);
	return {
		paintMs: painted.time - saved,
		saved,
		painted,
		group,
		same,
		tabsMatch: true,
	};
}
