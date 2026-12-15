import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import {
	cp,
	mkdir,
	mkdtemp,
	rename,
	rm,
	stat,
	symlink,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import { filePath, LibraryClient, projectId, RpcClient } from "@leaf/protocol";
import { expect, it } from "vitest";
import { serve } from "./index.ts";
import { edit } from "./testPaper.ts";

function launch(root: string) {
	return serve(root, 0, "127.0.0.1", undefined, undefined, createModels());
}

it("lists direct projects, protects the library root and persists multiple tags", async () => {
	const dir = await mkdtemp("/tmp/library-");
	const root = join(dir, "library");
	await mkdir(root);
	let server = await launch(root);
	const client = new LibraryClient(server.url);
	const url = new URL(server.url);
	url.pathname = "/projects";
	try {
		expect((await fetch(new URL("/projects", url))).status).toBe(403);
		expect(
			(await fetch(url, { headers: { origin: "https://other.test" } })).status,
		).toBe(403);
		for (const name of [
			"../escape",
			"/tmp/other",
			".hidden",
			"a/b",
			"..",
			"a\\b",
			"",
		]) {
			await expect(client.importZip(name, new Blob(), "")).rejects.toThrow(
				"无效",
			);
		}
		await expect(client.create("../outside")).rejects.toThrow("无效");
		const blank = await client.create("待删除");
		await stat(join(root, blank.name, ".git"));
		await client.delete(blank.id);
		await expect(stat(join(root, blank.name))).rejects.toMatchObject({
			code: "ENOENT",
		});
		const paper = join(root, "论文");
		await cp("fixtures/en-ieee", paper, { recursive: true });
		await mkdir(join(root, "invalid"));
		await symlink(paper, join(root, "link"));
		await symlink(join(paper, "main.tex"), join(root, "invalid", "main.tex"));
		await mkdir(join(root, ".hidden"));
		await writeFile(join(root, ".hidden", "main.tex"), "");
		const projects = await client.list();
		expect(projects).toHaveLength(1);
		const project = projects[0];
		if (!project) throw Error("project missing");
		expect(project).toMatchObject({
			name: "论文",
			bilingual: false,
		});
		await expect(client.tags(project.id, ["red", "red"])).rejects.toThrow(
			"无效",
		);
		const legacy = await client.labels({
			kind: "init",
			legacy: { blue: "旧名" },
		});
		expect(legacy.find((l) => l.id === "blue")?.name).toBe("旧名");
		await client.labels({
			kind: "save",
			id: "blue",
			name: "新名",
			color: "#45aeb1",
		});
		await expect(
			client.labels({ kind: "save", name: " 新名 ", color: "green" }),
		).rejects.toThrow("已存在");
		const added = (
			await client.labels({ kind: "save", name: "测试", color: "red" })
		).at(-1);
		if (!added) throw Error("missing label");
		await client.tags(project.id, ["blue", "purple", added.id]);
		await client.labels({ kind: "delete", id: added.id });
		await expect(client.tags(project.id, [added.id])).rejects.toThrow("已删除");
		await mkdir(join(paper, ".leaf", "zh"), { recursive: true });
		await writeFile(
			join(paper, ".leaf", "align.json"),
			JSON.stringify({
				version: 1,
				direction: "en-to-zh",
				files: { "main.tex": [] },
			}),
		);
		expect((await client.list())[0]?.bilingual).toBe(false);
		await writeFile(join(paper, ".leaf", "zh", "main.tex"), "译文");
		await server.close();
		server = await launch(root);
		const fresh = new LibraryClient(server.url);
		const labels = await fresh.labels({
			kind: "init",
			legacy: { blue: "旧名" },
		});
		expect(labels.find((l) => l.id === "blue")).toMatchObject({
			color: "#45aeb1",
			name: "新名",
		});
		expect(await fresh.list()).toMatchObject([
			{
				id: project.id,
				bilingual: true,
				tags: ["blue", "purple"],
			},
		]);
		await rename(paper, join(dir, "outside"));
		await symlink(join(dir, "outside"), paper);
		await expect(fresh.tags(project.id, [])).rejects.toThrow("找不到项目");
		expect(await fresh.list()).toEqual([]);
		const unknown = projectId.parse("0".repeat(32));
		for (const address of [
			fresh.home,
			fresh.projectUrl(project.id),
			fresh.projectUrl(unknown),
		]) {
			await expect(new RpcClient(address).ready).rejects.toThrow("连接失败");
			const pdf = new URL(address);
			pdf.pathname = "/pdf";
			expect((await fetch(pdf)).status).toBe(404);
		}
	} finally {
		await server.close();
		await rm(dir, { recursive: true, force: true });
	}
});

async function ready(client: RpcClient, after = 0) {
	await expect
		.poll(
			async () => {
				const f = await client.call("preview.current", {});
				return (
					!!f &&
					f.revision > after &&
					f.stage === "converged" &&
					f.syncState !== "pending" &&
					f.pages.length > 0
				);
			},
			{ timeout: 20000 },
		)
		.toBe(true);
	const frame = await client.call("preview.current", {});
	if (!frame?.pages[0]) throw Error("preview missing");
	return { revision: frame.revision, hash: frame.pages[0].hash };
}

async function pdfText(root: string, blob: Blob) {
	const path = join(root, "download.pdf");
	await writeFile(path, new Uint8Array(await blob.arrayBuffer()));
	return execFileSync("mutool", ["draw", "-q", "-F", "txt", path, "1"], {
		encoding: "utf8",
	});
}

it("shares edits only within a project and isolates preview, PDF, and cached covers", async () => {
	const root = await mkdtemp("/tmp/library-");
	const server = await launch(root);
	const library = new LibraryClient(server.url);
	try {
		const a = await library.create("A");
		const b = await library.create("B");
		await expect(library.create("B")).rejects.toThrow("已存在");
		const before = await library.cover(a.id);
		expect(before.pages).toBe(1);
		const cache = join(root, ".walnut", `${a.id}.cover`);
		const first = (await stat(cache)).ino;
		const cover = new URL(server.url);
		cover.pathname = `/projects/${a.id}/cover`;
		const tag = (await fetch(cover)).headers.get("etag");
		if (!tag) throw Error("Missing cover ETag");
		const refresh = () => fetch(cover, { headers: { "If-None-Match": tag } });
		expect((await refresh()).status).toBe(304);
		expect((await stat(cache)).ino).toBe(first);
		const client = new RpcClient(library.projectUrl(a.id));
		const other = new RpcClient(library.projectUrl(b.id));
		const shared = new RpcClient(library.projectUrl(a.id));
		const events: string[] = [];
		shared.on("doc.updates", () => events.push("shared"));
		other.on("doc.updates", () => events.push("other"));
		await Promise.all(
			[client, shared, other].map((c) => c.call("project.open", { root: "." })),
		);
		await expect(
			client.call("project.open", { root: join(root, "B") }),
		).rejects.toMatchObject({ code: "path_outside_project" });
		const initial = await ready(client);
		const original = await ready(other);
		const main = filePath.parse("main.tex");
		await edit(client, main, "\\null", "Changed in project A.");
		const changed = await ready(shared, initial.revision);
		expect(events).toEqual(["shared"]);
		expect((await other.call("doc.open", { path: main })).text).toContain(
			"\\null",
		);
		expect(await (await fetch(shared.fileUrl(main))).text()).toContain(
			"Changed in project A.",
		);
		expect(await (await fetch(other.fileUrl(main))).text()).toContain("\\null");
		expect((await fetch(other.pageUrl(changed.hash))).status).toBe(404);
		expect((await fetch(client.pageUrl(changed.hash))).status).toBe(200);
		expect(await pdfText(root, await client.pdf(changed.revision))).toContain(
			"Changed in project A.",
		);
		expect(
			await pdfText(root, await other.pdf(original.revision)),
		).not.toContain("Changed in project A.");
		await expect(other.pdf(changed.revision)).rejects.toThrow("预览已更新");
		const stale = await refresh();
		expect(stale.status).toBe(304);
		expect(stale.headers.get("etag")).toBe(tag);
		await expect.poll(async () => (await stat(cache)).ino).not.toBe(first);
		const after = await refresh();
		expect(after.status).toBe(200);
		expect(after.headers.get("etag")).not.toBe(tag);
		expect(
			hash("sha256", new Uint8Array(await before.image.arrayBuffer())),
		).not.toBe(hash("sha256", new Uint8Array(await after.arrayBuffer())));
	} finally {
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
}, 45000);

it("renames after closing an idle instance and moves its tags, cached cover and saved edit", async () => {
	const root = await mkdtemp("/tmp/library-");
	const server = await launch(root);
	const library = new LibraryClient(server.url);
	try {
		const item = await library.create("Original");
		await library.create("Taken");
		await library.tags(item.id, ["blue"]);
		await expect(library.rename(item.id, "../invalid")).rejects.toThrow("无效");
		await expect(library.rename(item.id, "Taken")).rejects.toThrow("已存在");
		const client = new RpcClient(library.projectUrl(item.id));
		await client.call("project.open", { root: "." });
		await expect(library.rename(item.id, "New")).rejects.toThrow("正在使用");
		const main = filePath.parse("main.tex");
		await edit(client, main, "\\null", "Saved paper.");
		await client.call("doc.save", { path: main });
		await ready(client);
		await library.cover(item.id);
		const cache = (id: string) => join(root, ".walnut", `${id}.cover`);
		const first = await stat(cache(item.id));
		client.socket.close();
		await new Promise((resolve) =>
			client.socket.addEventListener("close", resolve, { once: true }),
		);
		const next = await library.rename(item.id, "New");
		expect(next).toMatchObject({
			name: "New",
			tags: ["blue"],
			template: "blank",
		});
		expect(next.id).not.toBe(item.id);
		await expect(stat(cache(item.id))).rejects.toMatchObject({
			code: "ENOENT",
		});
		await expect(stat(join(root, "Original"))).rejects.toMatchObject({
			code: "ENOENT",
		});
		await expect(library.tags(item.id, [])).rejects.toThrow("找不到");
		await library.cover(next.id);
		expect((await stat(cache(next.id))).ino).toBe(first.ino);
		const reopened = new RpcClient(library.projectUrl(next.id));
		expect((await reopened.call("doc.open", { path: main })).text).toContain(
			"Saved paper.",
		);
		expect((await library.create("Original")).tags).toEqual([]);
	} finally {
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
}, 30000);
