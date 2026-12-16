import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { filePath } from "@leaf/protocol";
import { pino } from "pino";
import { expect, it, vi } from "vitest";
import { detectSystem, fontFiles, pdfFontMap } from "./fonts.ts";
import { missing, missingStyle, type Notes, scanTemplate } from "./resolve.ts";
import { TexService } from "./service.ts";
import { TexStore } from "./store.ts";

it("maps EC and TS1 metrics to bundled sizes only without CM-Super", () => {
	const files = [
		"ecrm1000.tfm",
		"ectt0800.tfm",
		"ectt1095.tfm",
		"tctt0800.tfm",
	];
	const maps = [
		"ec-lmtt10 Mono10 <lm-ec.enc <lmtt10.pfb\nec-lmtt8 Mono8 <lm-ec.enc <lmtt8.pfb\nts1-lmtt8 Mono8 <lm-ts1.enc <lmtt8.pfb",
	];
	const map = pdfFontMap(files, maps);
	expect(map).toContain("ectt0800 Mono8 <lm-ec.enc <lmtt8.pfb");
	expect(map).toContain("ectt1095 Mono10 <lm-ec.enc <lmtt10.pfb");
	expect(map).toContain("tctt0800 Mono8 <lm-ts1.enc <lmtt8.pfb");
	expect(pdfFontMap([...files, "cm-super-t1.map"], maps)).toBe(maps[0]);
	expect(pdfFontMap([], maps)).toBe(maps[0]);
});

function diagnostic(
	raw: string,
	severity: "error" | "warning" = "error",
): Notes {
	return [
		{ raw, message: raw, severity, line: 1, path: filePath.parse("main.tex") },
	];
}

it("keeps only actual file errors, handles wrapped fontspec text and respects explicit fontsets", () => {
	expect(
		missing(diagnostic("! LaTeX Error: File 'graphicx.sty' not found.")),
	).toEqual({ file: "graphicx.sty" });
	expect(
		missing(diagnostic("! I can't find file 'test.pdf'.")),
	).toBeUndefined();
	expect(
		missing(diagnostic("File 'optional.sty' not found.", "warning")),
	).toBeUndefined();
	expect(
		missing(diagnostic("! Font T1/cmr/m/n/10=ecrm1000 at 10.0pt not loadable")),
	).toEqual({ file: "ecrm1000.tfm" });
	expect(
		missing(
			diagnostic(
				'(ctex-fontset-windows.def\n! Package fontspec Error:\n(fontspec) The font "SimSun" cannot be found;',
			),
		),
	).toEqual({ font: "SimSun", fontset: "windows" });
	expect(
		fontFiles([{ font: "SimSun", fontset: "windows", target: "macnew" }]),
	).toEqual([
		{
			path: "ctex-fontset-windows.def",
			text: "\\input{ctex-fontset-macnew.def}\n",
		},
	]);
	expect(
		detectSystem(
			new Set(["SimSun", "SimHei", "KaiTi", "FangSong", "Microsoft YaHei"]),
		),
	).toBe("windows");
	expect(detectSystem(new Set(["Songti SC", "Heiti SC"]))).toBe("macnew");
	expect(detectSystem(new Set(["SimSun"]))).toBeUndefined();
});

it("detects explicit missing bibliography styles even with a PDF", () => {
	for (const line of [
		"I couldn't open style file acm.bst",
		"ERROR - Cannot find 'acm.bbx'",
		"File 'acm.cbx' not found.",
	]) {
		expect(missingStyle(diagnostic(line, "warning"))?.file).toMatch(/^acm\./);
	}
	for (const line of [
		"Using style acm.bst",
		"File 'main.bib' not found",
		"Cannot find citation 'style'",
	])
		expect(missingStyle(diagnostic(line))).toBeUndefined();
});

it("installs a missing style once despite a PDF and tracks it until the next full result", async ({
	onTestFinished,
}) => {
	const dir = await mkdtemp("/tmp/tex-bst-");
	onTestFinished(() => rm(dir, { recursive: true, force: true }));
	const store = await TexStore.open(dir);
	const service = new TexService(store, () => [], pino({ enabled: false }));
	onTestFinished(() => service.close());
	vi.spyOn(store, "refresh").mockResolvedValue(undefined);
	const fetch = vi.spyOn(service, "fetch").mockImplementation(async () => {
		vi.spyOn(store, "has").mockImplementation((name) => name === "bibtex");
	});
	const restart = vi.fn();
	const project = service.open("/paper", () => {}, restart);
	const issue = diagnostic("I couldn't open style file plain.bst", "warning");
	await project.source.compiled([], issue, undefined, () => true);
	expect(fetch).toHaveBeenCalledOnce();
	expect(restart).toHaveBeenCalledOnce();
	expect(service.usage("/paper").used).toEqual(["bibtex"]);
	await project.source.compiled([], issue, undefined, () => true);
	expect(fetch).toHaveBeenCalledOnce();
	expect(restart).toHaveBeenCalledOnce();
	expect(service.usage("/paper").used).toEqual([]);
}, 20000);

it("offers manual actions for font warnings after a successful PDF", async ({
	onTestFinished,
}) => {
	const dir = await mkdtemp("/tmp/tex-hints-");
	onTestFinished(() => rm(dir, { recursive: true, force: true }));
	const store = await TexStore.open(dir),
		service = new TexService(store, () => [], pino({ enabled: false }));
	onTestFinished(() => service.close());
	const install = vi.spyOn(store, "install");
	const lookup = vi.spyOn(store, "catalog");
	const restart = vi.fn();
	const p = service.open("/paper", () => {}, restart);
	const current = () => true;
	await p.source.compiled(
		["article.cls"],
		[],
		{ file: "booktabs.sty" },
		current,
	);
	expect(lookup).not.toHaveBeenCalled();
	await p.source.compiled(
		[],
		diagnostic(
			"Missing character: There is no 中 (U+4E2D) in font Latin.",
			"warning",
		),
		undefined,
		current,
	);
	expect(p.current.hints).toMatchObject([{ name: "fandol", index: 0 }]);
	p.installed(new Set(["fandol"]));
	expect(restart).toHaveBeenCalledOnce();
	await p.source.compiled(
		[],
		diagnostic("Font FandolSong was substituted", "warning"),
		undefined,
		current,
	);
	expect(p.current.hints).toMatchObject([{ name: "fandol" }]);
	await p.source.compiled(
		null,
		diagnostic('The font "FZShuSong-Z01" cannot be found'),
		undefined,
		current,
	);
	expect(p.current.issue?.kind).toBe("commercial");
	await p.source.compiled(
		null,
		diagnostic(
			'(ctex-fontset-fandol.def\n! Package fontspec Error:\n(fontspec) The font "FandolSong-Regular" cannot be found',
		),
		undefined,
		current,
	);
	expect(p.current.issue?.kind).toBe("large");
	expect(install).not.toHaveBeenCalled();
}, 20000);

it("keeps both previews' requests independent and cancels without restarting", async ({
	onTestFinished,
}) => {
	const dir = await mkdtemp("/tmp/tex-notify-");
	onTestFinished(() => rm(dir, { recursive: true, force: true }));
	const store = await TexStore.open(dir);
	const service = new TexService(store, () => [], pino({ enabled: false }));
	onTestFinished(() => service.close());
	vi.spyOn(store, "refresh").mockResolvedValue(undefined);
	const restart = vi.fn();
	const p = service.open("/paper", () => {}, restart);
	const current = () => true;
	const missingFont = diagnostic(
		'The font "FandolSong-Regular" cannot be found',
	);
	await p.source.compiled(null, missingFont, undefined, current);
	const original = p.current.issue;
	await p.translation.compiled([], [], undefined, current);
	expect(p.current.issue).toBe(original);
	await p.source.compiled([], [], undefined, current);
	await p.translation.compiled(null, missingFont, undefined, current);
	await p.source.compiled([], [], undefined, current);
	expect(p.current.issue).toMatchObject({
		kind: "large",
		label: "Fandol",
		category: "中文字体",
	});
	const id = p.current.issue?.id;
	if (!id) throw Error("Missing translation request");
	vi.spyOn(service, "fetch").mockImplementationOnce(
		async (_packages, _owner, signal) =>
			new Promise((_, reject) =>
				signal?.addEventListener("abort", () => reject(signal.reason)),
			),
	);
	const download = p.decide({ id, choice: "download" });
	expect(p.current.issue?.installing).toBe(true);
	await p.decide({ id, choice: "cancel" });
	await download;
	expect(restart).not.toHaveBeenCalled();
	expect(p.current.issue?.id).toBe(id);
	expect(p.current.issue?.installing).toBeFalsy();
	await p.translation.compiled([], [], undefined, current);
	expect(p.current.issue).toBeUndefined();
}, 20000);

it("follows only selected ZIP inputs and ignores comments, local styles and fontset=none", async ({
	onTestFinished,
}) => {
	const dir = await mkdtemp("/tmp/tex-inspect-");
	onTestFinished(() => rm(dir, { recursive: true, force: true }));
	const store = await TexStore.open();
	await writeFile(
		join(dir, "main.tex"),
		String.raw`\documentclass[fontset=none]{ctexart}
 \input{chapter}
 % \usepackage{hyperref}
 \usepackage{booktabs}`,
	);
	await writeFile(join(dir, "chapter.tex"), "\\usepackage{geometry}");
	await writeFile(join(dir, "booktabs.sty"), "\\RequirePackage{enumitem}");
	await writeFile(join(dir, "unused.tex"), "\\documentclass{IEEEtran}");
	const names = (await scanTemplate(dir, await store.catalog(), undefined)).map(
		(p) => p.name,
	);
	expect(names).toEqual(
		expect.arrayContaining(["ctex", "geometry", "enumitem"]),
	);
	for (const name of ["fandol", "hyperref", "booktabs", "ieeetran"])
		expect(names).not.toContain(name);
}, 15000);
