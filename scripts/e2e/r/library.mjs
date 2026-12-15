import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createModels, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { chromium } from "playwright-core";
import {
	fakeTranslation,
	fakeTranslator,
	preparePaper,
} from "../../../packages/server/src/fakeTranslation.ts";
import { serve } from "../../../packages/server/src/index.ts";
import { articleZip } from "../../../packages/server/src/testPaper.ts";
import { click } from "../p6/steps.mjs";

const dir = "out/r/library";
const title = "Timing Reflections in a Small Courtyard";
const shot = async (page, name) => {
	await page.mouse.move(1, 1);
	await page.screenshot({ path: `${dir}/${name}.png`, animations: "disabled" });
};
async function settings(page) {
	await page.getByTitle("设置", { exact: true }).click();
	await shot(page, "appearance");
	await click(page, "编辑器");
	const formula = page.locator(".code-sample .math-preview");
	await formula.waitFor();
	await page.getByLabel("代码主题").selectOption("navy");
	await page.getByLabel("编辑器字体").selectOption("serif");
	await page.getByLabel("编辑器字号").press("ArrowRight");
	await page.getByLabel("行高").press("ArrowRight");
	await page.getByLabel("行内 KaTeX").uncheck();
	await formula.waitFor({ state: "detached" });
	await page.getByLabel("行内 KaTeX").check();
	await formula.waitFor();
	await shot(page, "editor");
	await page.getByLabel("代码主题").selectOption("auto");
	await page.getByLabel("编辑器字体").selectOption("mono");
	await click(page, "Agent");
	await page.getByText("ChatGPT 套餐", { exact: true }).waitFor();
	await shot(page, "agent");
	await click(page, "宽幅");
	await click(page, "平铺");
	await page.getByLabel("圆角").selectOption("20");
	await page.getByLabel("全局提示词").fill("仅用于新会话");
	await page.getByLabel("模糊半径").press("Home");
	await page.getByLabel("不透明度").press("Home");
	await shot(page, "agent-min");
	await page.getByLabel("模糊半径").press("End");
	await page.getByLabel("不透明度").press("End");
	await click(page, "TeX 资源");
	await page.locator(".tex-list").waitFor();
	await click(page, "浏览");
	await page.locator(".tex-tabs button").filter({ hasText: "宏包" }).click();
	await page.getByLabel("搜索资源").fill("booktabs");
	await page.getByText("booktabs", { exact: true }).waitFor();
	await click(page, "关闭设置");
}
async function create(page, root) {
	await click(page, "新建项目");
	const input = page.getByLabel("上传 ZIP 模板");
	await input.setInputFiles({
		name: "broken.zip",
		mimeType: "application/zip",
		buffer: Buffer.from("broken"),
	});
	await page.locator(".project-dialog [role=alert]").waitFor();
	await input.setInputFiles({
		name: "新项目.zip",
		mimeType: "application/zip",
		buffer: await articleZip(
			root,
			String.raw`\documentclass{article}
\begin{document}Journal sample.\end{document}`,
		),
	});
	await page.getByRole("button", { name: "创建", exact: true }).waitFor();
	assert.equal(await page.locator(".zip-missing").count(), 0);
	await click(page, "创建");
	await page.locator(".original").waitFor();
	await page.keyboard.press("Control+k");
	const panel = page.locator(".agent-float");
	await panel.waitFor();
	assert.deepEqual(
		await panel.evaluate((el) => [
			el.offsetWidth,
			getComputedStyle(el).borderRadius,
		]),
		[560, "20px"],
	);
	await page.getByLabel("给 Agent 的消息").fill("问候");
	await click(page, "发送");
	await panel.locator(".answer").first().waitFor();
	await shot(page, "float");
	await click(page, "关闭浮窗");
	await click(page, "返回项目主页");
}
async function labels(page) {
	await click(page, "新增标签");
	const field = page.getByLabel("标签名称");
	await click(page, "更改颜色 · 新标签");
	await shot(page, "add-label");
	await click(page, "紫色");
	await field.fill("会议论文");
	await field.press("Enter");
	await page.getByText("标签名已存在").waitFor();
	await field.fill("排版校对");
	await field.press("Enter");
	await click(page, "更改颜色 · 排版校对");
	await click(page, "红色");
	await page
		.locator(".label-line")
		.filter({ hasText: "排版校对" })
		.locator('i[data-color="red"]')
		.waitFor();
	await click(page, `设置标签 · ${title}`);
	await click(page.locator(".project-dialog"), "排版校对");
	await click(page.locator(".project-dialog"), "会议论文");
	await click(page.locator(".project-dialog"), "审稿返修");
	await click(page, "保存");
	await page.locator(".project-dialog").waitFor({ state: "detached" });
	await page.getByTitle("重命名 · 审稿返修").click();
	await page.getByLabel("标签名称").fill("二轮返修");
	await page.getByLabel("标签名称").press("Enter");
	await click(page, "二轮返修");
	assert.equal(await page.locator(".project").count(), 1);
	await click(page, "二轮返修");
	await click(page, "列表");
	await page.getByLabel("搜索项目").fill("二轮");
	assert.equal(await page.locator(".project").count(), 1);
	await page.getByLabel("搜索项目").clear();
	await page.reload();
	await page.locator(".project-list .tags").getByText("二轮返修").waitFor();
	await shot(page, "list");
	await click(page, "瀑布流");
	await click(page, "更改颜色 · 排版校对");
	await click(page, "删除标签");
	await shot(page, "delete-label");
	await click(page, "确认删除 · 1 个项目解除关联");
	await page
		.getByText("排版校对", { exact: true })
		.first()
		.waitFor({ state: "detached" });
}
async function gaps(page, width) {
	await page.setViewportSize({ width, height: 900 });
	await page.waitForTimeout(250);
	const sizes = await page.evaluate(() => {
		const groups = [...document.querySelectorAll(".dv-groupview")]
			.map((el) => el.getBoundingClientRect())
			.sort((a, b) => a.x - b.x);
		const [side, source, pdf] = groups;
		const x = (pdf.left + source.right) / 2,
			y = source.y + 140;
		const hits = Array.from({ length: 21 }, (_, i) =>
			document.elementFromPoint(x + i - 10, y)?.classList.contains("dv-sash"),
		).filter(Boolean).length;
		return {
			width: innerWidth,
			left: side.left,
			gap: pdf.left - source.right,
			hits,
			radius: getComputedStyle(document.querySelector(".dv-groupview"))
				.borderRadius,
		};
	});
	assert.ok(Math.abs(sizes.gap - (width <= 1320 ? 2 : 3)) < 0.05);
	assert.equal(sizes.left, width <= 1320 ? 2 : 3);
	assert.equal(sizes.radius, width <= 1320 ? "5px" : "6px");
	assert.ok(sizes.hits >= 8 && sizes.hits <= 10, JSON.stringify(sizes));
	return sizes;
}
async function endpoints(page) {
	const results = [];
	for (const side of ["shadow", "original"]) {
		const source = page.locator(`.${side} .cm-scroller`);
		for (const delta of [100000, -100000]) {
			await source.hover();
			await page.mouse.wheel(0, delta);
			await page.waitForTimeout(450);
			const rows = await page
				.locator(".editor .cm-scroller")
				.evaluateAll((els) =>
					els.map((el) => ({
						top: el.scrollTop,
						max: el.scrollHeight - el.clientHeight,
					})),
				);
			assert.equal(rows.length, 2);
			assert.ok(
				rows.every(
					(r) => r.max > 0 && Math.abs(r.top - (delta > 0 ? r.max : 0)) <= 1,
				),
				JSON.stringify(rows),
			);
			results.push({ side, delta, rows });
			if (delta > 0) await shot(page, `bottom-${side}`);
		}
	}
	return results;
}
async function paper(page, result) {
	const enter = () => page.getByRole("link", { name: title }).click();
	await enter();
	await page.locator(".original").waitFor();
	await page.locator(".pdf .sheet img").first().waitFor();
	result.sizes = [await gaps(page, 1440), await gaps(page, 1200)];
	await shot(page, "narrow");
	await gaps(page, 1440);
	await shot(page, "workspace");
	const before = await page.locator(".pdf").boundingBox();
	await page.mouse.move(before.x - 1.5, before.y + 150);
	await page.mouse.down();
	await page.mouse.move(before.x + 47, before.y + 150, { steps: 12 });
	await page.mouse.up();
	const after = await page.locator(".pdf").boundingBox();
	assert.ok(after.width < before.width - 35);
	await page.reload();
	await page.locator(".original").waitFor();
	const restored = await page.locator(".pdf").boundingBox();
	assert.ok(Math.abs(restored.width - after.width) < 2);
	result.resize = {
		before: before.width,
		after: after.width,
		restored: restored.width,
	};
	await click(page, "双语");
	await click(page, "开始英译中");
	await page
		.locator('.init-progress[data-state="completed"]')
		.waitFor({ timeout: 60000 });
	await page.locator(".shadow").waitFor();
	result.initial = result.translations;
	assert.ok(result.initial > 0);
	await click(page, "双语");
	await click(page, "返回项目主页");
	await page.locator(".languages span").waitFor();
	await page.locator(".cover img").nth(2).waitFor();
	await shot(page, "home");
	await page.getByTitle("切换明暗").click();
	await shot(page, "dark");
	await page.getByTitle("设置", { exact: true }).click();
	await click(page, "Agent");
	await shot(page, "agent-dark");
	await click(page, "关闭设置");
	await page.getByTitle("切换明暗").click();
	await enter();
	await page.locator(".original").waitFor();
	await click(page, "双语");
	await page.locator(".shadow").waitFor();
	await page.locator('[data-file="sections/study1.tex"]').click();
	await page
		.locator(".shadow .cm-line")
		.filter({ hasText: "较弱" })
		.first()
		.waitFor();
	await page.waitForTimeout(900);
	assert.equal(
		await page.locator(".bilingual button").filter({ hasText: "续做" }).count(),
		0,
	);
	result.reopened = result.translations - result.initial;
	assert.equal(result.reopened, 0);
	await shot(page, "reopened");
	await page.getByText("调试", { exact: true }).click();
	await page
		.getByText(`双语生成请求 · 本项目自服务启动累计 ${result.initial} 次`)
		.waitFor();
	await shot(page, "requests");
	await page.getByText("调试", { exact: true }).click();
	result.scroll = await endpoints(page);
}
export async function libraryAcceptance(browser) {
	await mkdir(dir, { recursive: true });
	const root = await mkdtemp("/tmp/leaf-library-");
	const result = { translations: 0, errors: [] };
	const models = createModels(),
		fake = fakeTranslator();
	models.setProvider(fake.provider);
	fake.setResponses(
		Array.from({ length: 200 }, () => ({ messages }) => {
			const input = messages.at(-1).content;
			if (JSON.stringify(input).includes("问候")) {
				result.instructions = messages[0].content.endsWith("\n\n仅用于新会话");
				return fauxAssistantMessage("你好。");
			}
			result.translations++;
			return fauxAssistantMessage(fakeTranslation(input));
		}),
	);
	await preparePaper(`${root}/${title}`);
	const service = await serve(
		root,
		0,
		"127.0.0.1",
		undefined,
		undefined,
		models,
	);
	const page = await browser.newPage({
		viewport: { width: 1440, height: 900 },
	});
	page.setDefaultTimeout(12000);
	page.on("pageerror", (e) => result.errors.push(e.message));
	try {
		await cp("fixtures/zh-thesis", `${root}/学位论文`, { recursive: true });
		await page.goto(service.url.href);
		await page.locator(".cover img").nth(1).waitFor();
		await settings(page);
		await create(page, root);
		assert.equal(result.instructions, true);
		await labels(page);
		await paper(page, result);
		assert.deepEqual(result.errors, []);
		result.passed = true;
	} catch (error) {
		await shot(page, "failed");
		throw error;
	} finally {
		await page.close();
		await service.close();
		await rm(root, { recursive: true, force: true });
		await writeFile(`${dir}/acceptance.json`, JSON.stringify(result, null, 2));
	}
}
if (import.meta.main) {
	const browser = await chromium.launch({
		executablePath: "/usr/bin/chromium",
		args: ["--no-sandbox"],
	});
	try {
		await libraryAcceptance(browser);
	} finally {
		await browser.close();
	}
}
