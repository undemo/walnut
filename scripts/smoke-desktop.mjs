import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { _electron } from "playwright-core";

const dir = await mkdtemp(join(tmpdir(), "walnut-smoke-"));
const shots = "out/0.6.0";
await mkdir(shots, { recursive: true });
const [exe, ...args] = process.argv.slice(2);
async function launch(...flags) {
	const app = await _electron.launch({
		executablePath: resolve(exe),
		args: [...args, ...flags, `--user-data-dir=${join(dir, "profile")}`],
		env: { ...process.env, WALNUT_LIBRARY: join(dir, "library") },
	});
	createInterface({ input: app.process().stdout }).on("line", (line) => {
		if (line.includes('"msg":"preview.')) console.log(line);
	});
	return app;
}
let app = await launch();
let page = await app.firstWindow();
page.setDefaultTimeout(30000);
const click = (name) => page.getByRole("button", { name, exact: true }).click();
async function choose(label, file) {
	const picker = page.waitForEvent("filechooser");
	await page.getByLabel(label, { exact: true }).click();
	await (await picker).setFiles(file);
}
async function shot(name) {
	await page.screenshot({ path: join(shots, `${name}.png`) });
}
// Hold a proxied stream open until the desktop client cancels it.
async function checkNetwork() {
	const closed = Promise.withResolvers();
	const proxy = createServer((req, res) => {
		if (req.url !== "http://walnut.invalid/stream")
			return res.writeHead(404).end();
		res.once("close", closed.resolve);
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		res.write("data: first\n\n");
	});
	await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
	let timeout;
	try {
		const read = app.evaluate(async ({ session }, port) => {
			const network = session.fromPartition("walnut-services");
			await network.setProxy({
				mode: "fixed_servers",
				proxyRules: `127.0.0.1:${port}`,
			});
			const controller = new AbortController();
			try {
				const response = await fetch("http://walnut.invalid/stream", {
					method: "POST",
					body: "stream",
					signal: controller.signal,
				});
				const reader = response.body.getReader();
				const first = await reader.read();
				controller.abort();
				const done = await reader.read().then(
					(part) => part.done,
					() => true,
				);
				return done && new TextDecoder().decode(first.value);
			} finally {
				await network.setProxy({ mode: "system" });
			}
		}, proxy.address().port);
		const [chunk] = await Promise.race([
			Promise.all([read, closed.promise]),
			new Promise((_, reject) => {
				timeout = setTimeout(
					() => reject(Error("Proxy stream did not cancel")),
					10000,
				);
			}),
		]);
		assert.equal(chunk, "data: first\n\n");
		console.log("Desktop proxy, streaming and cancellation passed");
	} finally {
		clearTimeout(timeout);
		proxy.close();
		proxy.closeAllConnections();
	}
}
async function cachedEdit() {
	await app.close();
	app = await launch("--force-device-scale-factor=2");
	page = await app.firstWindow();
	page.setDefaultTimeout(30000);
	const frames = new Map();
	let restored;
	page.on("websocket", (socket) =>
		socket.on("framereceived", ({ payload }) => {
			const message = JSON.parse(payload);
			const frame =
				message.method === "preview.frame" ? message.params : message.result;
			const hash = frame?.pages?.[0]?.hash;
			if (!hash || !frame.timings) return;
			if (frame.timings.totalMs === 0) restored = frame;
			if (frame.stage === "live") frames.set(hash, frame.revision);
		}),
	);
	await page.locator(".project-link").filter({ hasText: "Example" }).click();
	const image = page.locator('.sheet[data-sheet="1"] img[data-hash]');
	await image.waitFor();
	const before = await image.getAttribute("data-hash");
	assert.equal(restored?.pages[0].hash, before, "Expected a cached PDF");
	await page
		.locator(".original .cm-lineNumbers")
		.getByText("4", { exact: true })
		.click();
	await page.keyboard.insertText("Edited in walnut");
	await page.waitForFunction((hash) => {
		const img = document.querySelector('.sheet[data-sheet="1"] img[data-hash]');
		return img && img.dataset.hash !== hash && img.complete && img.naturalWidth;
	}, before);
	const after = await image.getAttribute("data-hash");
	const revision = frames.get(after);
	assert.ok(
		revision > restored.revision,
		"Expected a new Live revision on screen",
	);
	console.log("Cached PDF updated", restored.revision, revision);
	await shot("edited");
}
try {
	await page.getByRole("button", { name: "新建项目", exact: true }).waitFor();
	await checkNetwork();
	await click("新建项目");
	assert.ok(await page.evaluate(() => window.walnut?.library));
	await page.getByLabel("项目名称").fill("Example");
	await click("创建空白项目");
	await page.locator(".original .cm-content").waitFor();
	// A clean Windows install builds both XeTeX and Tectonic formats on the first paper.
	const timeout = process.platform === "win32" ? 90000 : 30000;
	await page.locator(".pages img").first().waitFor({ timeout });
	const file = join(dir, "result.pdf");
	const download = await app.evaluateHandle(
		({ session }, path) => ({
			finished: new Promise((resolve) =>
				session.defaultSession.once("will-download", (_event, item) => {
					item.setSavePath(path);
					item.once("done", (_event, state) => resolve(state));
				}),
			),
		}),
		file,
	);
	await page
		.getByRole("button", { name: "下载", exact: true })
		.click({ timeout });
	await page.getByRole("button", { name: "下载 PDF" }).click({ timeout });
	assert.equal(await download.evaluate((d) => d.finished), "completed");
	const pdf = await readFile(file);
	assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
	console.log("PDF", pdf.length);
	await cachedEdit();
	await click("新建文件");
	const dialog = page.locator(".action-dialog");
	await dialog.locator("input").fill("notes.tex");
	await dialog.locator("[type=submit]").click();
	await page.locator('[data-file="notes.tex"]').waitFor();
	await click("新建文件夹");
	await dialog.locator("input").fill("notes");
	await shot("create");
	await dialog.locator("[type=submit]").click();
	const notes = page.locator('[data-file="notes"]');
	await notes.click({ button: "right" });
	await click("重命名");
	await dialog.locator("input").fill("renamed");
	await dialog.locator("[type=submit]").click();
	const renamed = page.locator('[data-file="renamed"]');
	await renamed.click({ button: "right" });
	await click("删除");
	await dialog.locator("[type=submit]").click();
	await renamed.waitFor({ state: "detached" });
	const upload = page.waitForResponse(
		(r) => new URL(r.url()).pathname === "/assets",
	);
	await choose("上传", "fixtures/zh-thesis/figures/profile.png");
	const result = await upload;
	assert.equal(result.status(), 201);
	await page.locator('[data-file="profile.png"]').click();
	await page.waitForFunction(() =>
		Array.from(document.images).some(
			(i) => i.naturalWidth && i.src.includes("/file?"),
		),
	);
	await shot("upload");
	await click("返回项目主页");
	await click("切换明暗");
	await click("新建项目");
	const git = (...args) => execFileSync("git", args, { cwd: dir });
	git("init", "-q");
	await writeFile(
		join(dir, "main.tex"),
		"\\documentclass{article}\n\\begin{document}Hello\\end{document}",
	);
	git("add", "main.tex");
	await choose("上传 ZIP 模板", {
		name: "Template.zip",
		mimeType: "application/zip",
		buffer: git("archive", "--format=zip", git("write-tree").toString().trim()),
	});
	await page.getByRole("button", { name: "创建", exact: true }).waitFor();
	await shot("zip");
	await click("创建");
	await page
		.locator(".original .cm-content")
		.getByText("Hello", { exact: false })
		.first()
		.waitFor();
	console.log("Upload and ZIP passed");
} catch (error) {
	await shot("failure");
	console.error((await page.locator("body").innerText()).slice(-800));
	throw error;
} finally {
	await app.close();
	await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
