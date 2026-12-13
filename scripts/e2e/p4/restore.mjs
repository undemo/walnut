import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { go, revision, selectFile, waitUntil } from "../browser.mjs";
import { chapter } from "../session.mjs";
import {
	button,
	checkFiles,
	diffTab,
	expand,
	git,
	other,
	paragraph,
	section,
	selectVersion,
	shot,
	sourceTab,
	text,
} from "./steps.mjs";

async function restore({ page, events }, action, accept = true) {
	const count = events.results.length;
	let message;
	page.once("dialog", async (dialog) => {
		message = dialog.message();
		if (accept) await dialog.accept();
		else await dialog.dismiss();
	});
	await action.click();
	assert.ok(message?.includes("回滚到"));
	if (!accept) return assert.equal(count, events.results.length);
	const result = await waitUntil(() => events.results[count]);
	if (result.error) throw Error(result.error.message);
	assert.ok(result.result.undo);
	await page.locator('.history[aria-busy="false"]').waitFor();
	const notice = page.locator(".restore-notice");
	await button(notice, "撤销").waitFor();
	const label = await notice.locator("output").innerText();
	const scope = message.includes("整个项目")
		? "项目"
		: message.includes("这一段")
			? "段落"
			: "文件";
	assert.equal(label, `已回滚${scope}`);
	return { label, message };
}
async function cursor(page) {
	if (!(await page.locator(".original").isVisible())) await sourceTab(page);
	await page.waitForFunction(() =>
		getSelection()?.anchorNode?.parentElement?.closest(".cm-line"),
	);
	return page.evaluate(() => {
		const selection = getSelection();
		const range = selection.getRangeAt(0).cloneRange();
		const line = range.startContainer.parentElement.closest(".cm-line");
		range.setStart(line, 0);
		return range.toString();
	});
}
async function changed(page, needle, present) {
	await page.waitForFunction(
		({ needle, present }) =>
			document.querySelector(".cm-content").innerText.includes(needle) ===
			present,
		{ needle, present },
	);
}

export async function block(ctx) {
	const { page, root, second, source } = ctx;
	await page.bringToFront();
	await sourceTab(page);
	await go(page, source, "H22bA", "背景水位");
	const caret = await cursor(page);
	assert.ok(caret.includes("H22bA"));
	await diffTab(page);
	const action = button(paragraph(page, "H22cA"), "回滚此段");
	const previous = await text(root),
		otherText = await text(root, other);
	await restore(ctx, action, false);
	assert.equal(await text(root), previous);
	const rev = await revision(page);
	const result = await restore(ctx, action);
	const expected = previous.replace("这里暂时保留", "这里保留");
	assert.notEqual(expected, previous);
	assert.equal(await text(root), expected);
	assert.equal(await text(root, other), otherText);
	assert.equal(await cursor(page), caret);
	for (const tab of [page, second]) {
		await changed(tab, "这里保留方向未决", true);
		await changed(tab, "这里暂时保留方向未决", false);
		await tab.waitForFunction((n) => trace.frames.at(-1).revision > n, rev);
	}
	await diffTab(page);
	await page.locator(".comparison").evaluate((el) => {
		el.scrollTop = 0;
	});
	await checkFiles(page, [chapter, other]);
	await shot(page, "05-block");
	return {
		...result,
		caret,
		cancelledFirst: true,
		tabsMatch: true,
		preview: await revision(page),
	};
}
async function undoNotice({ page, events }) {
	const count = events.results.length;
	await button(page, "撤销").click();
	const result = await waitUntil(() => events.results[count]);
	if (result.error) throw Error(result.error.message);
	assert.equal(result.result.undo, null);
	await page
		.locator(".restore-notice")
		.getByText("已撤销", { exact: true })
		.waitFor();
	assert.equal(await button(page, "撤销").count(), 0);
	await page.locator('.history[aria-busy="false"]').waitFor();
	return { message: "已撤销", redo: false };
}
export async function undo(ctx, previous, otherText) {
	const { page, root } = ctx;
	await page.waitForTimeout(650);
	const result = await undoNotice(ctx);
	assert.equal(await text(root), previous);
	assert.equal(await text(root, other), otherText);
	await sourceTab(page);
	await changed(page, "这里暂时保留方向未决", true);
	assert.equal(git(root, "log", "--format=%s"), "初稿");
	await shot(page, "06-undo");
	await button(page, "关闭提示").click();
	assert.equal(await page.locator(".restore-notice").count(), 0);
	return result;
}
export async function file(ctx, id, original, otherText) {
	const { page, root } = ctx;
	await selectVersion(page, id);
	await expand(page);
	const result = await restore(ctx, button(section(page), "回滚文件"));
	assert.equal(await text(root), original);
	assert.equal(await text(root, other), otherText);
	await sourceTab(page);
	await go(page, original, "H23bA", "现场草图");
	await changed(page, "H23bA", true);
	await page.keyboard.press("Control+End");
	await changed(page, "新增独立段落", false);
	await shot(page, "07-file");
	await selectFile(ctx.second, other);
	await ctx.second.keyboard.press("Control+End");
	await ctx.second.keyboard.insertText("另一份文件继续编辑。");
	await page.locator(".restore-notice").waitFor({ state: "detached" });
	await waitUntil(async () =>
		(await text(root, other)).includes("另一份文件继续编辑"),
	);
	await shot(page, "07-edit");
	await selectFile(ctx.second, chapter);
	return result;
}

const metadata = ".leaf/notes.json";
async function projectChanges(page, id, root) {
	await writeFile(join(root, metadata), "{}");
	await mkdir(join(root, ".leaf/cache"), { recursive: true });
	for (const p of [".leaf/cache/check", "main.log"])
		await writeFile(join(root, p), "keep");
	await selectVersion(page, id);
	await section(page, "new.txt").locator(".added").waitFor();
	await section(page, "old.txt").locator(".deleted").waitFor();
	await section(page, "figures/profile.png").locator(".modified").waitFor();
	await checkFiles(page, ["figures/profile.png", "new.txt", "old.txt", other]);
	await page
		.locator(".comparison")
		.screenshot({ path: "out/r/p4/review/project.png", scale: "css" });
}

export async function project(ctx, id) {
	const { page, root } = ctx;
	const image = join(root, "figures/profile.png"),
		added = join(root, "new.txt"),
		old = join(root, "old.txt");
	const original = await readFile(image);
	const newer = await readFile("out/r/p4/01-setup.png");
	await writeFile(added, "新文件");
	await writeFile(image, newer);
	await rm(old);
	await projectChanges(page, id, root);
	const result = await restore(ctx, button(page, "回滚项目"));
	assert.deepEqual(await readFile(image), original);
	assert.equal(existsSync(added), false);
	assert.equal(await text(root, "old.txt"), "旧文件");
	for (const p of [".leaf/cache/check", "main.log"])
		assert.equal(await text(root, p), "keep");
	assert.equal(existsSync(join(root, metadata)), false);
	await shot(page, "08-project");
	const undo = await undoNotice(ctx);
	assert.deepEqual(await readFile(image), newer);
	assert.equal(await text(root, metadata), "{}");
	assert.equal(await text(root, "new.txt"), "新文件");
	assert.equal(existsSync(old), false);
	assert.equal(git(root, "log", "--format=%s"), "初稿");
	await truncate(added, 51 * 1024 * 1024);
	await selectVersion(page, id);
	await page.locator(".oversized").filter({ hasText: "new.txt" }).waitFor();
	await shot(page, "08-undo");
	return {
		...result,
		undo,
		binaryBytes: original.length,
		ignoredPreserved: true,
		metadataRestored: true,
		oversized: true,
	};
}
/** Delay one real doc.push until the same editor has received the history update. */
export async function holdInput(page, gate) {
	await page.routeWebSocket("**/rpc?*", (client) => {
		const server = client.connectToServer();
		gate.close = () => client.close();
		client.onMessage((raw) => {
			const m = JSON.parse(raw);
			if (gate.hold && m.method === "doc.push") {
				gate.hold = false;
				gate.release = () => server.send(raw);
			} else server.send(raw);
		});
		server.onMessage((raw) => {
			const m = JSON.parse(raw);
			if (gate.release && m.result?.accepted === false) gate.rejected = true;
			client.send(raw);
		});
	});
}

export async function disconnected({ second, gate }) {
	await second.bringToFront();
	await gate.close();
	await second.keyboard.press("Control+s");
	const error = second.locator("footer [role=alert]");
	await error.waitFor();
	await new Promise((resolve) => setTimeout(resolve, 2300));
	assert.match(await error.innerText(), /保存失败.*连接已关闭/);
	await second
		.locator("footer")
		.first()
		.screenshot({ path: "out/r/p4/review/save-error.png", scale: "css" });
	return error.innerText();
}
async function pendingInput({ page, second, gate }, original) {
	await sourceTab(page);
	await go(page, original, "H22cA", "保留方向未决");
	await page.keyboard.insertText("临时编辑");
	await second.bringToFront();
	await second.locator(".cm-content").focus();
	await go(second, original, "H22bA", "在背景段");
	await changed(second, "临时编辑", true);
	gate.hold = true;
	await second.keyboard.insertText("同时键入");
	await waitUntil(() => gate.release);
	await second.keyboard.press("Control+s");
}
export async function concurrent(ctx, id, original) {
	const { page, second, gate, root } = ctx;
	await pendingInput(ctx, original);
	await page.bringToFront();
	await selectVersion(page, id);
	await expand(page);
	await restore(ctx, button(paragraph(page, "H22cA"), "回滚此段"));
	await changed(second, "临时编辑", false);
	await changed(second, "同时键入", true);
	assert.equal(await second.locator(".topbar output").count(), 0);
	gate.release();
	await second.locator(".topbar output").waitFor();
	await page.locator(".restore-notice").waitFor({ state: "detached" });
	await waitUntil(async () => (await text(root)).includes("同时键入"));
	assert.equal(gate.rejected, true);
	assert.equal(
		await text(root),
		original.replace("H22bA} 在背景段", "H22bA} 同时键入在背景段"),
	);
	await sourceTab(page);
	await changed(page, "同时键入", true);
	await page.waitForFunction(
		() => trace.frames.at(-1).stage === "converged",
		undefined,
		{ timeout: 30000 },
	);
	const final = await page.evaluate(() => trace.frames.at(-1));
	assert.deepEqual(final.diagnostics, []);
	await shot(page, "09-rebase");
	return {
		converged: final.revision,
		staleRejected: true,
		retryPersisted: true,
		bothEditorsMatch: true,
	};
}
