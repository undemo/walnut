import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { get } from "node:http";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { frame } from "../../packages/protocol/src/index.ts";

export const output = "out/r/p2";
export const chapter = "sections/study4.tex";
export const desktop = { width: 1500, height: 960 };

/** Read the launch URL from the same executable that just dev runs. */
export function startServer(
	project,
	cache,
	onLog,
	entry = "packages/server/src/main.ts",
) {
	const started = performance.now();
	const child = spawn(process.execPath, [entry, project], {
		env: { ...process.env, XDG_CACHE_HOME: cache },
		stdio: ["ignore", "pipe", "inherit"],
	});
	const exit = once(child, "exit");
	const lines = createInterface({ input: child.stdout });
	const address = new Promise((resolve) =>
		lines.on("line", (line) => {
			if (line.startsWith("http://")) resolve(new URL(line));
			else {
				if (onLog && line.startsWith("{")) onLog(JSON.parse(line));
				console.log(line);
			}
		}),
	);
	const ready = Promise.race([
		address,
		exit.then(([code]) => {
			throw new Error(`服务提前退出 (${code})`);
		}),
	]);
	return {
		pid: child.pid,
		started,
		ready,
		async close() {
			if (child.exitCode === null && child.signalCode === null)
				child.kill("SIGTERM");
			await exit;
		},
	};
}

/** Observe actual WebSocket deliveries and image requests in the browser. */
export function observe(page) {
	const frames = [],
		images = [],
		errors = [];
	page.on("pageerror", (error) => errors.push(error.message));
	page.on("request", (request) => {
		const url = new URL(request.url());
		if (url.pathname.startsWith("/pages/"))
			images.push({
				path: url.pathname,
				scale: Number(url.searchParams.get("scale")),
			});
	});
	page.on("websocket", (socket) =>
		socket.on("framereceived", ({ payload }) => {
			const message = JSON.parse(payload);
			if (message.method === "preview.frame")
				frames.push({ ...frame.parse(message.params), at: performance.now() });
		}),
	);
	return { frames, images, errors };
}

export function screenshot(page, name) {
	return page.screenshot({ path: join(output, `${name}.png`), scale: "css" });
}
export function loaded(page) {
	return page.waitForFunction(
		() =>
			document.querySelectorAll(".sheet img[data-page]").length === 20 &&
			[...document.querySelectorAll(".sheet img[data-page]")].every(
				(image) => image.complete && image.naturalWidth > 0,
			),
	);
}
export async function openChapter(page) {
	await page.locator(`[data-file="${chapter}"]`).click();
	await page.locator(`.original[data-path="${chapter}"]`).waitFor();
}

function upgradeStatus(address, origin) {
	return new Promise((resolve, reject) => {
		const request = get(
			address,
			{
				headers: {
					Connection: "Upgrade",
					Upgrade: "websocket",
					"Sec-WebSocket-Version": "13",
					"Sec-WebSocket-Key": "dGhlIHNhbXBsZSBub25jZQ==",
					...(origin ? { Origin: origin } : {}),
				},
			},
			(response) => {
				response.resume();
				resolve(response.statusCode);
			},
		);
		request.on("upgrade", (_, socket) => {
			socket.destroy();
			resolve(101);
		});
		request.on("error", reject);
	});
}
export async function checkAccess(page, url) {
	const rpc = new URL("/rpc", url);
	const noTokenWs = await upgradeStatus(rpc);
	rpc.search = url.search;
	const foreignOrigin = await upgradeStatus(rpc, "https://example.org");
	const noTokenHttp = (await page.goto(url.origin)).status();
	assert.deepEqual([noTokenHttp, noTokenWs, foreignOrigin], [403, 403, 403]);
	await screenshot(page, "06-denied");
	return { noTokenHttp, noTokenWs, foreignOrigin };
}
