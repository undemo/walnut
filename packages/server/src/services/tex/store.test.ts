import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { existsSync } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rm,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entries } from "tar";
import { afterEach, expect, it, vi } from "vitest";
import { Catalog } from "./catalog.ts";
import { IntegrityError, Mirrors, unpack } from "./mirror.ts";
import { seed, TexStore } from "./store.ts";

const release = "name 00texlive.config\ndepend release/2026\n\n";
function record(name: string, files: string[], data = Buffer.from("example")) {
	return [
		`name ${name}`,
		"shortdesc Example",
		`containersize ${data.length}`,
		`containerchecksum ${hash("sha512", data)}`,
		"docfiles size=1",
		" RELOC/doc/wrong.sty",
		"runfiles size=1",
		...files.map((path) => ` ${path}`),
		"",
		"",
	].join("\n");
}

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

it("maps only 2026 runtime files and prefers LaTeX over generic names", () => {
	const c = new Catalog(
		release +
			record("generic", ["texmf-dist/tex/generic/x/sample.sty"]) +
			record("example", [
				"RELOC/tex/latex/x/sample.sty",
				"RELOC/tex/latex/../../escape.sty",
				"RELOC/tex/latex/install.exe",
			]) +
			record("ref", ["RELOC/bibtex/bst/standard/plain.bst"]) +
			record("type", ["texmf-dist/fonts/opentype/public/font.otf"]),
	);
	expect(c.resolve("sample.sty")?.name).toBe("example");
	expect(c.resolve("plain.bst")?.category).toBe("bibliography");
	expect(c.resolve("font.otf")?.category).toBe("fonts");
	expect(c.files.size).toBe(3);
	expect(() => new Catalog(release.replace("2026", "2025"))).toThrow("2026");
});

it("drains tar padding before checking the xz exit status", async ({
	onTestFinished,
}) => {
	const root = await mkdtemp(join(tmpdir(), "tex-pad-"));
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	const dest = join(root, "test.tar.xz");
	await writeFile(join(root, "example.sty"), "test");
	execFileSync("tar", ["-cJf", dest, "-b", "4096", "example.sty"], {
		cwd: root,
	});
	const names = await unpack(dest, async (stream) => {
		const files = [];
		for await (const item of entries(stream, { strict: true }))
			files.push(item.path);
		return files;
	});
	expect(names).toEqual(["example.sty"]);
});

it("fails over on HTTP and checksum errors without replacing a verified archive", async ({
	onTestFinished,
}) => {
	const root = await mkdtemp(join(tmpdir(), "tex-test-"));
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	const dest = join(root, "test.tar.xz");
	const pkg = new Catalog(
		release + record("demo", ["RELOC/tex/latex/demo.sty"]),
	).package("demo");
	const mirrors = new Mirrors([
		"https://unavailable",
		"https://broken",
		"https://valid",
	]);
	const fetch = vi
		.fn()
		.mockResolvedValueOnce(new Response("", { status: 503 }))
		.mockResolvedValueOnce(new Response("invalid"))
		.mockResolvedValueOnce(new Response("example"));
	vi.stubGlobal("fetch", fetch);
	await mirrors.archive(pkg, dest);
	expect(fetch).toHaveBeenCalledTimes(3);
	fetch.mockImplementation(async () => new Response("invalid"));
	await expect(mirrors.archive(pkg, dest)).rejects.toBeInstanceOf(
		IntegrityError,
	);
	expect(fetch.mock.calls[3]?.[0]).toBe("https://valid/archive/demo.tar.xz");
	expect(await readFile(dest, "utf8")).toBe("example");
});

it("coalesces shared installs, keeps the last view on failure, and reopens offline", async ({
	onTestFinished,
}) => {
	const root = await mkdtemp(join(tmpdir(), "tex-cache-"));
	onTestFinished(() => rm(root, { recursive: true, force: true }));
	const store = await TexStore.open(
		root,
		seed,
		new Mirrors(["https://fixture"]),
	);
	const path = "tex/latex/example";
	await mkdir(join(root, path), { recursive: true });
	await writeFile(join(root, path, "example.sty"), "example");
	await writeFile(join(root, path, "unlisted.sty"), "ignore");
	await writeFile(join(root, path, "pdftex.map"), "collision");
	const data = execFileSync("tar", ["-cJf", "-", path], { cwd: root });
	const c = new Catalog(
		release +
			record("example", [`RELOC/${path}/example.sty`], data) +
			record("collision", [`RELOC/${path}/pdftex.map`], data) +
			record("more", [`RELOC/${path}/more.sty`], data),
	);
	vi.spyOn(store, "catalog").mockResolvedValue(c);
	const fetch = vi.fn(async () => new Response(data));
	vi.stubGlobal("fetch", fetch);
	const original = store.view;
	await Promise.all([store.install(["example"]), store.install(["example"])]);
	expect(fetch).toHaveBeenCalledOnce();
	expect(existsSync(original)).toBe(false);
	expect(store.owner("example.sty")?.bytes).toBe(7);
	expect(existsSync(join(store.view, "unlisted.sty"))).toBe(false);
	const current = store.view;
	const before = await readdir(root);
	await expect(store.install(["collision"])).rejects.toMatchObject({
		code: "EEXIST",
	});
	expect(await readdir(root)).toEqual(before);
	expect(store.view).toBe(current);
	fetch.mockImplementation(async () => {
		throw Error("offline");
	});
	await expect(store.install(["more"])).rejects.toThrow("镜像");
	expect(store.view).toBe(current);
	const restored = await TexStore.open(root, seed, new Mirrors([]));
	await restored.install(["example"]);
	expect(await readFile(join(restored.view, "example.sty"), "utf8")).toBe(
		"example",
	);
	await restored.remove("latex");
	expect(restored.has("latex")).toBe(true);
	await writeFile(join(current, "readers", "active"), "");
	await restored.remove("example");
	expect(await readFile(join(current, "example.sty"), "utf8")).toBe("example");
	expect(existsSync(join(current, "retired"))).toBe(true);
	expect(restored.installed).toHaveLength(0);
	expect(existsSync(join(restored.view, "example.sty"))).toBe(false);
	expect(existsSync(join(restored.view, "article.cls"))).toBe(true);
}, 20000);
