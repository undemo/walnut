import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { git } from "../p4/steps.mjs";
import { chapter } from "../session.mjs";
import {
	adjacent,
	afterEdits,
	coldBlock,
	density,
	halfSentence,
	jump,
	pictures,
	split,
} from "./anchors.mjs";
import { crossing } from "./cross.mjs";
import { gates, revisions } from "./revisions.mjs";
import { session, shot } from "./ui.mjs";

async function first(browser, zh, source, steps) {
	const s = await session(browser, zh);
	try {
		steps[1] = { zh: await jump(s.page) };
		await shot(s.page, "01-zh");
		steps[2] = await halfSentence(s.page);
		steps[3] = await adjacent(s.page);
		steps[4] = await pictures(s.page);
		steps[5] = await afterEdits(s.page, source);
		steps[6] = { split: await split(s.page, source) };
	} catch (e) {
		await shot(s.page, "failure");
		console.error(
			await s.page
				.locator(".inspector, .cm-activeLineGutter,.tab")
				.allTextContents(),
		);
		throw e;
	} finally {
		await s.close();
	}
}
async function liveSteps(browser, zh, source, steps) {
	const live = await session(browser, zh, 2, gates);
	try {
		steps[7] = await revisions(live.page, source, live.extra);
		steps[8] = await crossing(live.page, source, live.extra);
	} catch (e) {
		await shot(live.page, "failure");
		console.error(
			await live.page
				.locator(".inspector,.cm-activeLineGutter,.tab")
				.allTextContents(),
			await live.page.evaluate(() => syncTrace.replies.slice(-3)),
		);
		throw e;
	} finally {
		await live.close();
	}
}
export async function acceptance(browser) {
	await mkdir("out/r/p3", { recursive: true });
	const dir = await mkdtemp("/tmp/leaf-p3-browser-"),
		zh = join(dir, "zh"),
		en = join(dir, "en"),
		steps = {};
	const result = { steps, passed: false };
	try {
		await cp("fixtures/zh-thesis", zh, { recursive: true });
		git(zh, "init", "-q");
		await cp("fixtures/en-ieee", en, { recursive: true });
		git(en, "init", "-q");
		const source = await readFile(join(zh, chapter), "utf8");
		await first(browser, zh, source, steps);
		const cold = await session(browser, zh);
		try {
			steps[6].reopened = await coldBlock(cold.page, steps[6].split);
		} finally {
			await cold.close();
		}
		await rm(zh, { recursive: true, force: true });
		await cp("fixtures/zh-thesis", zh, { recursive: true });
		git(zh, "init", "-q");
		await liveSteps(browser, zh, source, steps);
		steps[1].en = [];
		for (const scale of [1, 2, 3])
			steps[1].en.push(await density(browser, en, scale));
		result.passed = Object.keys(steps).length === 8;
	} finally {
		await writeFile(
			"out/r/p3/acceptance.json",
			JSON.stringify(result, null, 2),
		);
		await rm(dir, { recursive: true, force: true });
	}
}
if (import.meta.main) {
	const b = await chromium.launch({
		executablePath: "/usr/bin/chromium",
		args: ["--no-sandbox"],
	});
	try {
		await acceptance(b);
	} finally {
		await b.close();
	}
}
