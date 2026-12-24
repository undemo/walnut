import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { NativeSource } from "@leaf/native";
import type { Catalog } from "./catalog.ts";

export const systems = {
	windows: "SimSun",
	macnew: "Songti SC Regular",
	noto: "Noto Serif CJK SC",
};
export type SystemFont = keyof typeof systems;
export function detectSystem(families: Set<string>): SystemFont | undefined {
	if (
		["SimSun", "SimHei", "KaiTi", "FangSong", "Microsoft YaHei"].every((f) =>
			families.has(f),
		)
	)
		return "windows";
	if (families.has("Songti SC") && families.has("Heiti SC")) return "macnew";
	if (families.has(systems.noto) && families.has("Noto Sans CJK SC"))
		return "noto";
}
export function systemFont() {
	if (process.platform === "win32") {
		const dir = join(process.env.SystemRoot ?? "C:\\Windows", "Fonts");
		return [
			"simsun.ttc",
			"simhei.ttf",
			"simkai.ttf",
			"simfang.ttf",
			"msyh.ttc",
		].every((f) => existsSync(join(dir, f)))
			? "windows"
			: undefined;
	}
	const list = spawnSync("fc-list", [":", "family"], {
		encoding: "utf8",
		windowsHide: true,
	});
	return detectSystem(new Set(list.stdout?.trim().split(/[,\n]/)));
}

export const noto = String.raw`\setCJKmainfont{Noto Serif CJK SC}
\setCJKsansfont{Noto Sans CJK SC}
\setCJKmonofont{Noto Sans CJK SC}
\setCJKfamilyfont{zhsong}{Noto Serif CJK SC}
\setCJKfamilyfont{zhhei}{Noto Sans CJK SC}
`;
export type FontChoice = {
	font: string;
	fontset?: string | undefined;
	target: string;
};
export function fontFiles(choices: FontChoice[]): NativeSource[] {
	const files = new Map<string, string>();
	for (const { font, target, fontset } of choices) {
		if (fontset && fontset !== target) {
			files.set(
				`ctex-fontset-${fontset}.def`,
				`\\input{ctex-fontset-${target}.def}\n`,
			);
		} else {
			const replacement =
				systems[target as SystemFont] ??
				(target === "fandol" ? "FandolSong-Regular.otf" : target);
			files.set(
				`${font.replaceAll(" ", "")}.fontspec`,
				"\\defaultfontfeatures[" +
					font +
					"]{UprightFont=" +
					replacement +
					"}\n",
			);
		}
	}
	return Array.from(files, ([path, text]) => ({ path, text }));
}

export function findFont(catalog: Catalog, font: string) {
	const name = font.replaceAll(" ", "");
	for (const filename of [
		font,
		`${name}.otf`,
		`${name}-Regular.otf`,
		`${name}.ttf`,
		`${name}-Regular.ttf`,
	]) {
		const pkg = catalog.resolve(filename);
		if (pkg?.category === "fonts") return { pkg, filename };
	}
}

const ecFaces: Record<string, string> = {
	rm: "r",
	bx: "bx",
	ti: "ri",
	sl: "ro",
	bi: "bxi",
	bl: "bxo",
	rb: "b",
	cc: "csc",
	sc: "csco",
	ss: "ss",
	si: "sso",
	sx: "ssbx",
	so: "ssbo",
	tt: "tt",
	it: "tti",
	st: "tto",
	tc: "tcsc",
	vt: "vtt",
	vi: "vtto",
};

/** EC supplies metrics only. Reuse Latin Modern's registered encoding and Type 1 outline. */
export function pdfFontMap(files: string[], maps: string[]) {
	const fonts = maps.join("\n");
	if (!files.includes("ecrm1000.tfm") || files.includes("cm-super-t1.map"))
		return fonts;

	const faces = new Map<string, { size: number; mapping: string }[]>();
	for (const line of fonts.split("\n")) {
		const match = /^(ec-lm[a-z]+|ts1-lm[a-z]+)(\d+)(\s+.+)$/.exec(line);
		if (!match) continue;
		const [, face = "", size, mapping = ""] = match;
		const choices = faces.get(face) ?? [];
		choices.push({ size: Number(size), mapping });
		faces.set(face, choices);
	}
	for (const choices of faces.values()) choices.sort((a, b) => b.size - a.size);

	const aliases = [];
	for (const file of files) {
		if (!/^[et]c[a-z]{2}\d{4}\.tfm$/.test(file)) continue;
		const encoding = file.startsWith("ec") ? "ec" : "ts1";
		const face = ecFaces[file.slice(2, 4)];
		const choices = faces.get(`${encoding}-lm${face}`);
		// EC design sizes are in hundredths of a point.
		const points = Number(file.slice(4, 8)) / 100;
		const outline = choices?.find((c) => c.size <= points) ?? choices?.at(-1);
		if (outline) aliases.push(file.slice(0, -4) + outline.mapping);
	}
	return [fonts, ...aliases].join("\n");
}
