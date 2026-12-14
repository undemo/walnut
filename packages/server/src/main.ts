#!/usr/bin/env node
import { createInterface } from "node:readline";
import { serve } from "./index.ts";

const root = process.argv[2];
if (!root) throw new Error("用法: leaf-server <项目或项目库目录>");
const service = await serve(
	root,
	Number(process.env.LEAF_PORT ?? 0),
	process.env.LEAF_HOST ?? "127.0.0.1",
);
console.log(service.url.href);
if (process.platform === "win32") {
	const input = createInterface({
		input: process.stdin,
		output: process.stdout,
	});
	let stopping = false;
	async function stop() {
		if (stopping) return;
		stopping = true;
		try {
			await service.close();
			input.close();
			process.exitCode = 0;
			console.log("已保存并关闭");
		} catch (error) {
			process.exitCode = 1;
			console.error(error, "关闭失败，请解除文件占用后再次输入 exit。");
			stopping = false;
		}
	}
	input.on("line", (line) => {
		if (line.trim() === "exit") void stop();
	});
	input.on("SIGINT", stop);
	process.on("SIGINT", stop);
	process.on("SIGTERM", stop);
} else {
	process.once("SIGTERM", service.close);
	process.once("SIGINT", service.close);
}
