import { execFileSync } from "node:child_process";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { createModels } from "@earendil-works/pi-ai";
import { filePath, LibraryClient, RpcClient, TexClient } from "@leaf/protocol";
import { expect, it, vi } from "vitest";
import { serve } from "./index.ts";
import { Mirrors } from "./services/tex/mirror.ts";
import { seed, TexStore } from "./services/tex/store.ts";
import { articleZip, edit } from "./testPaper.ts";

const wait = { timeout: 30000, interval: 60 };
async function fixture() {
	const dir = await mkdtemp("/tmp/leaf-tex-");
	vi.stubEnv("XDG_CACHE_HOME", dir);
	const root = join(dir, "library");
	await mkdir(root);
	const mirrors = new Mirrors([]);
	const store = await TexStore.open(
		join(dir, "walnut-tex", "2026"),
		seed,
		mirrors,
	);
	const catalog = await store.catalog();
	const request = vi
		.spyOn(mirrors, "archive")
		.mockImplementation(async (pkg, file, _signal, progress) => {
			const style = `tex/latex/${pkg.name}/${pkg.name}.sty`;
			await mkdir(join(dir, "tex/latex", pkg.name), { recursive: true });
			await writeFile(join(dir, style), `\\ProvidesPackage{${pkg.name}}\n`);
			const bytes = execFileSync("tar", ["-cJf", "-", style], { cwd: dir });
			await writeFile(file, bytes);
			progress?.(pkg.name, pkg.size, pkg.size);
		});
	for (const name of ["booktabs", "enumitem", "xcolor"]) {
		const pkg = catalog.package(name);
		pkg.files = [`tex/latex/${name}/${name}.sty`];
		pkg.dependencies = [];
	}
	const server = await serve(
		root,
		0,
		"127.0.0.1",
		60,
		undefined,
		createModels(),
		undefined,
		store,
	);
	const library = new LibraryClient(server.url);
	const tex = new TexClient(server.url);
	return {
		root,
		library,
		tex,
		store,
		request,
		async close() {
			await server.close();
			vi.unstubAllEnvs();
			await rm(dir, { force: true, recursive: true });
		},
	};
}
const example = String.raw`\documentclass{article}
\usepackage{booktabs}
\begin{document}Original\end{document}`;
async function ready(rpc: RpcClient, after = 0) {
	return vi.waitFor(async () => {
		const frame = await rpc.call("preview.current", {});
		if (!frame || frame.revision <= after || frame.stage !== "converged")
			throw Error("Waiting for PDF");
		expect(frame.diagnostics.filter((n) => n.severity === "error")).toEqual([]);
		expect(frame.pages).toHaveLength(1);
		return frame;
	}, wait);
}

it("recovers a dynamic Live miss and a Full miss offline, keeps intervening edits, and refreshes only affected projects", async ({
	onTestFinished,
}) => {
	const { root, library, tex, request, close } = await fixture();
	onTestFinished(close);
	const a = await library.create("A");
	const b = await library.create("B");
	const dynamic = example.replace(
		"\\usepackage{booktabs}",
		"\\def\\pkg{booktabs}\\usepackage{\\pkg}",
	);
	await writeFile(join(root, "A/main.tex"), dynamic);
	const gate = Promise.withResolvers<void>();
	const ok = request.getMockImplementation();
	if (!ok) throw Error("fixture");
	request
		.mockRejectedValueOnce(new AggregateError([], "offline"))
		.mockImplementationOnce(async (...args) => {
			await gate.promise;
			await ok(...args);
		});
	const rpc = new RpcClient(library.projectUrl(a.id));
	const issue = await vi.waitFor(async () => {
		const { issue } = await rpc.call("tex.current", {});
		if (issue?.kind !== "offline") throw Error("offline offer");
		return issue;
	}, wait);
	expect(issue.items.map((p) => p.name)).toEqual(["booktabs"]);
	const retry = rpc.call("tex.decide", { id: issue.id, choice: "retry" });
	await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
	const path = filePath.parse("main.tex");
	await edit(rpc, path, "Original", "Updated");
	gate.resolve();
	await retry;
	const initial = await ready(rpc);
	expect((await rpc.pdf(initial.revision)).size).toBeGreaterThan(1000);
	expect(await readFile(join(root, "A/main.tex"), "utf8")).toContain("Updated");
	expect(request).toHaveBeenCalledTimes(2);
	await expect(
		rpc.call("tex.decide", { id: issue.id, choice: "retry" }),
	).rejects.toThrow("变化");
	const second = new RpcClient(library.projectUrl(b.id));
	await second.call("preview.setEngine", { engine: "full" });
	await edit(
		second,
		path,
		"\\begin{document}",
		"\\usepackage{booktabs,enumitem}\\begin{document}",
	);
	const full = await ready(second);
	expect((await second.pdf(full.revision)).size).toBeGreaterThan(1000);
	expect(request).toHaveBeenCalledTimes(3);
	const { projects, confirmation } = await tex.remove("booktabs");
	expect(projects.sort()).toEqual(["A", "B"]);
	await tex.remove("booktabs", confirmation);
	await tex.install("booktabs");
	expect((await ready(rpc, initial.revision)).revision).toBe(
		initial.revision + 1,
	);
	expect((await ready(second, full.revision)).revision).toBe(full.revision + 1);
	await tex.install("xcolor");
	expect(await tex.remove("xcolor")).toEqual({ projects: [] });
	expect((await rpc.call("preview.current", {}))?.revision).toBe(
		initial.revision + 1,
	);
	const clear = await tex.remove();
	expect(clear.projects.sort()).toEqual(["A", "B"]);
	await tex.remove(undefined, clear.confirmation);
	expect(await tex.list()).toEqual([]);
	expect((await tex.remove()).confirmation).toBeDefined();
}, 60000);

it("stages ZIPs without publishing, starts prefetch without waiting and rechecks usage on rename", async ({
	onTestFinished,
}) => {
	const { root, library, tex, request, close } = await fixture();
	onTestFinished(close);
	const gate = Promise.withResolvers<void>();
	const ok = request.getMockImplementation();
	if (!ok) throw Error("fixture");
	request.mockImplementationOnce(async (...args) => {
		await gate.promise;
		await ok(...args);
	});
	const file = new Blob([
		await articleZip(root, example, example.replace("booktabs", "enumitem")),
	]);
	expect(await library.inspectZip(file, "")).toEqual({
		entries: ["alternate.tex", "paper.tex"],
	});
	const draft = await library.inspectZip(file, "paper.tex");
	if ("entries" in draft) throw Error("no entry");
	expect(draft.items.map((i) => i.name)).toEqual(["booktabs"]);
	expect(await library.list()).toEqual([]);
	await library.discardZip(draft.id);
	expect((await readdir(root)).some((s) => s.startsWith(".import-"))).toBe(
		false,
	);
	const second = await library.inspectZip(file, "paper.tex");
	if ("entries" in second) throw Error("no entry");
	const item = await library.createZip("Draft", second.id);
	const rpc = new RpcClient(library.projectUrl(item.id));
	expect((await rpc.call("tex.current", {})).prefetch[0]?.name).toBe(
		"booktabs",
	);
	gate.resolve();
	await ready(rpc);
	expect(request).toHaveBeenCalledOnce();
	expect((await rpc.call("tex.current", {})).prefetch).toEqual([]);
	rpc.socket.close();
	const impact = await tex.remove("booktabs");
	expect(impact.projects).toEqual(["Draft"]);
	await vi.waitFor(() => library.rename(item.id, "Published"), wait);
	const changed = await tex.remove("booktabs", impact.confirmation);
	expect(changed.projects).toEqual(["Published"]);
	expect(changed.confirmation).not.toBe(impact.confirmation);
	await tex.remove("booktabs", changed.confirmation);
	expect(await tex.list()).toEqual([]);
}, 50000);
