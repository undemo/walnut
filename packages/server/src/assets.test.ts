import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type FilePath, filePath, type RpcClient } from "@leaf/protocol";
import { expect, test, vi } from "vitest";
import {
	edit,
	post,
	project,
	restore,
	send,
	start,
	stop,
} from "./testPaper.ts";

async function checkPreview(url: URL, path: FilePath) {
	const preview = new URL(url);
	preview.pathname = "/file";
	preview.searchParams.set("preview", "1");
	preview.searchParams.set("path", path);
	const response = await fetch(preview);
	expect(response.headers.get("content-type")).toBe("image/png");
	expect(
		Buffer.from(await response.arrayBuffer())
			.subarray(1, 4)
			.toString(),
	).toBe("PNG");
}
test("convert figures, downscale and preview through authenticated HTTP", async () => {
	const root = await project(),
		s = await start(root),
		url = s.server.url;
	try {
		for (const [name, path, dimensions] of [
			["courtyard-layout.heic", "figures/courtyard-layout.png", "1080x540"],
			["microphone-height.webp", "figures/microphone-height.png", "3000x1500"],
			["pulse-window.svg", "figures/pulse-window.pdf", "810x405"],
		] as const) {
			const sent = await send(url, name);
			expect(sent.path).toBe(path);
			expect(sent.snippet).toContain(
				`\\includegraphics[width=0.9\\linewidth]{${path}}`,
			);
			expect(
				execFileSync("vipsheader", [join(root, path)], { encoding: "utf8" }),
			).toContain(dimensions);
			await checkPreview(url, sent.path);
		}
		const paths = await Promise.all([
			send(url, "courtyard-layout.heic"),
			send(url, "courtyard-layout.heic"),
		]);
		expect(paths.map((p) => p.path).sort()).toEqual([
			"figures/courtyard-layout-2.png",
			"figures/courtyard-layout-3.png",
		]);
	} finally {
		await stop(s);
		await rm(root, { recursive: true });
	}
}, 20000);
test("reject unsafe uploads and preserve arbitrary attachments", async () => {
	const root = await project(),
		s = await start(root),
		url = s.server.url;
	try {
		await symlink("/tmp", join(root, "external"));
		const bytes = Buffer.from("measurements");
		for (const dir of ["..", "/tmp", ".git", "x/.leaf", "external"]) {
			const response = await post(url, "test.txt", bytes, dir);
			expect(response.status).toBe(400);
		}
		const bad = await post(url, "forged.png", await readFile("/bin/true"));
		expect(bad.status).toBe(415);
		expect(await bad.json()).toMatchObject({ code: "type_mismatch" });
		const broken = await post(
			url,
			"broken.svg",
			Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><path>'),
		);
		expect(broken.status).toBe(422);
		const oversized = await post(
			url,
			"too-big.dat",
			Buffer.alloc(50 * 1024 * 1024 + 1),
		);
		expect(oversized.status).toBe(413);
		expect(existsSync(join(root, "figures"))).toBe(false);
		const ok = await post(url, "trace.dat", bytes, "");
		expect(await ok.json()).toEqual({ path: "trace.dat", snippet: null });
		expect(await readFile(join(root, "trace.dat"))).toEqual(bytes);
	} finally {
		await stop(s);
		await rm(root, { recursive: true });
	}
}, 20000);

test("save pending edits before moving a tree, restore a deleted file", async () => {
	const root = await project(),
		s = await start(root),
		{ rpc } = s;
	const dir = filePath.parse("notes"),
		from = filePath.parse("notes/memo.tex"),
		to = filePath.parse("paper/memo.tex");
	try {
		await rpc.call("fs.create", { path: dir, kind: "directory" });
		expect(await rpc.call("fs.list", {})).toContainEqual({
			path: dir,
			directory: true,
			editable: false,
		});
		const draft = filePath.parse("notes/memo.txt");
		await rpc.call("fs.create", { path: draft, kind: "file" });
		await rpc.call("fs.rename", { from: draft, to: from });
		await edit(rpc, from, "", "Echo");
		const moved: unknown[] = [];
		rpc.on("fs.changed", (e) => moved.push(...(e.moved ?? [])));
		await rpc.call("fs.rename", { from: dir, to: filePath.parse("paper") });
		expect(moved).toContainEqual({ from, to });
		expect((await rpc.call("doc.open", { path: to })).text).toBe("Echo");
		await expect(rpc.call("doc.open", { path: from })).rejects.toMatchObject({
			code: "file_unavailable",
		});
		const { before } = await rpc.call("fs.delete", {
			path: filePath.parse("paper"),
		});
		if (!before) throw Error("missing snapshot");
		expect(existsSync(join(root, "paper"))).toBe(false);
		await restore(rpc, before, { path: to });
		expect((await rpc.call("doc.open", { path: to })).text).toBe("Echo");
	} finally {
		await stop(s);
		await rm(root, { recursive: true });
	}
});
test("protect main, occupied targets, ignored and hidden paths", async () => {
	const root = await project(),
		dir = filePath.parse("notes"),
		path = filePath.parse("notes/ignored.txt"),
		main = filePath.parse("main.tex");
	await mkdir(join(root, dir));
	await writeFile(join(root, path), "ignored");
	await writeFile(join(root, ".gitignore"), "ignored.txt\n");
	const s = await start(root),
		{ rpc } = s;
	try {
		await expect(rpc.call("fs.delete", { path: main })).rejects.toMatchObject({
			code: "main_protected",
		});
		await expect(
			rpc.call("fs.rename", { from: path, to: main }),
		).rejects.toMatchObject({ code: "file_exists" });
		await expect(
			rpc.call("fs.rename", { from: dir, to: filePath.parse("notes/sub") }),
		).rejects.toMatchObject({ code: "invalid_move" });
		await expect(rpc.call("fs.delete", { path: dir })).rejects.toMatchObject({
			code: "history_unavailable",
		});
		await writeFile(join(root, dir, ".secret"), "private");
		await expect(
			rpc.call("fs.rename", { from: dir, to: filePath.parse("next") }),
		).rejects.toMatchObject({ code: "path_outside_project" });
		expect(await readFile(join(root, path), "utf8")).toBe("ignored");
	} finally {
		await stop(s);
		await rm(root, { recursive: true });
	}
});
async function pinned(rpc: RpcClient, path: FilePath) {
	await rpc.call("bilingual.init", { direction: "en-to-zh" });
	const status = () => rpc.call("bilingual.status", { path });
	await vi.waitFor(
		async () => expect((await status()).progress?.state).toBe("completed"),
		{ timeout: 5000 },
	);
	const enBlockId = (await status()).entries[0]?.en?.id;
	if (!enBlockId) throw Error("missing pair");
	await rpc.call("bilingual.pin", { enBlockId, pinned: true });
	return (await status()).entries;
}
test("retain paired IDs, lock and translation across move, delete and rollback", async () => {
	const root = await project(),
		from = filePath.parse("old.tex"),
		path = filePath.parse("sections/new.tex");
	await mkdir(join(root, "sections"));
	await writeFile(
		join(root, "main.tex"),
		"\\documentclass{article}\n\\begin{document}\n\\input{old}\n\\end{document}\n",
	);
	await writeFile(join(root, from), "A short pulse.\n");
	const s = await start(root),
		{ rpc } = s;
	try {
		const entries = await pinned(rpc, from);
		expect(entries[0]?.pinned).toBe(true);
		await expect(
			rpc.call("fs.rename", { from, to: filePath.parse("draft.txt") }),
		).rejects.toMatchObject({ code: "type_mismatch" });
		const chinese = await readFile(join(root, ".leaf/zh/old.tex"), "utf8");
		await rpc.call("fs.rename", { from, to: path });
		expect(existsSync(join(root, ".leaf/zh/old.tex"))).toBe(false);
		const check = async () => {
			expect((await rpc.call("bilingual.status", { path })).entries).toEqual(
				entries,
			);
			expect(
				await readFile(join(root, ".leaf/zh/sections/new.tex"), "utf8"),
			).toBe(chinese);
		};
		await check();
		const { before } = await rpc.call("fs.delete", { path });
		expect(existsSync(join(root, ".leaf/zh/sections/new.tex"))).toBe(false);
		if (!before) throw Error("missing snapshot");
		await restore(rpc, before, "project");
		await check();
	} finally {
		await stop(s);
		await rm(root, { recursive: true });
	}
}, 15000);
