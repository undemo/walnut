import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import type { PreviewFrame, TexDownload } from "@leaf/protocol";
import { basePackages, type Catalog, type TexPackage } from "./catalog.ts";
import { type FontChoice, findFont, type SystemFont } from "./fonts.ts";

export const large = 20 * 1024 * 1024;
export const download = ({ name, size }: TexPackage): TexDownload => ({
	name,
	bytes: size,
});
export const total = (items: TexDownload[]) =>
	items.reduce((sum, item) => sum + item.bytes, 0);
export type Notes = PreviewFrame["diagnostics"];
export type Miss =
	| { file: string }
	| { font: string; fontset?: string | undefined };
const filePattern =
	/(?:File\s+['\x60"]|I can't find file\s+['\x60"])([\w+.-]+\.(?:sty|cls|clo|def|cfg|ldf|fd|tfm|vf|otf|ttf|ttc|pfb|map|enc|bst|bbx|cbx|lbx|dbx|tex|pro|tec))['"]?(?:\s+not found|\s+could not be found|[.\n]|$)/i;
/** Only fatal TeX diagnostics reach here. A failed optional lookup is normal. */
export function missing(notes: Notes): Miss | undefined {
	for (const note of notes) {
		if (note.severity !== "error") continue;
		const text = note.raw.replaceAll(/\s*\(fontspec\)\s*/g, " ");
		const file =
			filePattern.exec(text)?.[1] ??
			/Font [^=\n]+=([\w+.-]+)(?: at [\d.]+pt)? not loadable/
				.exec(text)?.[1]
				?.concat(".tfm");
		if (file) return { file };
		const font = /The font "([\p{L}\p{N} ._-]{1,100})" cannot be found/iu.exec(
			text,
		)?.[1];
		if (font)
			return {
				font,
				fontset:
					/ctex-fontset-(\w+)\.def[^()]*\s*! Package fontspec Error/i.exec(
						text,
					)?.[1],
			};
	}
}

/** A PDF can be emitted even when the bibliography tool had no style. */
export function missingStyle(notes: Notes) {
	for (const { message } of notes) {
		const file =
			/(?:couldn't open style file|can(?:not|'t) (?:find|locate)|could not find)\s+['"\x60]?([\w+.-]+\.(?:bst|bbx|cbx))\b/i.exec(
				message,
			)?.[1] ??
			/\b([\w+.-]+\.(?:bst|bbx|cbx))['"]?\s+(?:not found|could not be found)/i.exec(
				message,
			)?.[1];
		if (file) return { file };
	}
}

export function suggestion(text: string, catalog: Catalog) {
	if (
		/Missing character:.*\(U\+(?:[3-9A-F][\dA-F]{3}|2[\dA-F]{4})\)/i.test(text)
	)
		return catalog.packages.get("fandol");
	const name = /(?:font|Font shape)\s+['\x60"[]?([\w+.-]+)/i.exec(text)?.[1];
	if (name && /substitut|not available|undefined|not found/i.test(text))
		return findFont(catalog, name)?.pkg;
}

// The TL package graph includes other engines. Keep only XeLaTeX dependencies here.
const required: Record<string, string[]> = {
	biblatex: [
		"etoolbox",
		"kvoptions",
		"logreq",
		"pdftexcmds",
		"url",
		"infwarerr",
		"ltxcmds",
		"graphics",
		"kvsetkeys",
		"l3packages",
	],
	ctex: ["xecjk", "zhnumber", "tools", "etoolbox"],
	xecjk: ["fontspec", "l3packages"],
	fontspec: ["l3packages"],
	ieeetran: ["psnfss", "times", "helvetic", "courier", "dvips"],
	graphics: ["graphics-cfg"],
	psnfss: ["graphics"],
};
export function plan(catalog: Catalog, names: Iterable<string>) {
	const all = new Set(names);
	for (const name of all) {
		if (basePackages.includes(name)) continue;
		const pkg = catalog.packages.get(name);
		if (!pkg) continue;
		const extra =
			required[name] ??
			pkg.dependencies.filter(
				(d) => catalog.packages.get(d)?.category === "packages",
			);
		for (const dep of extra) all.add(dep);
	}
	return [...all].flatMap((name) => {
		const pkg = catalog.packages.get(name);
		return pkg && !basePackages.includes(name) ? [pkg] : [];
	});
}

export function resolve(
	catalog: Catalog,
	miss: Miss,
):
	| { packages: TexPackage[]; alias?: FontChoice; commercial?: boolean }
	| undefined {
	if ("file" in miss) {
		const pkg = catalog.resolve(miss.file);
		if (pkg)
			return {
				packages: /\.(?:bst|bbx|cbx)$/i.test(miss.file)
					? [pkg]
					: plan(catalog, [pkg.name]),
			};
		return;
	}
	const found = findFont(catalog, miss.font);
	if (found) {
		const result = { packages: [found.pkg] };
		if (found.filename === miss.font || miss.fontset) return result;
		return { ...result, alias: { ...miss, target: found.filename } };
	}
	return {
		packages: [catalog.package("fandol")],
		alias: { ...miss, target: "fandol" },
		commercial: true,
	};
}

const extensions: Record<string, string> = {
	documentclass: "cls",
	LoadClass: "cls",
	usepackage: "sty",
	RequirePackage: "sty",
	bibliographystyle: "bst",
	include: "tex",
	input: "tex",
};
/** Scan only the chosen entry and its local inputs inside the unpacked archive. */
export async function scanTemplate(
	root: string,
	catalog: Catalog,
	system: SystemFont | undefined,
) {
	const files = new Set(
		await readdir(root, { recursive: true }).then((files) =>
			files.map((f) => f.replaceAll("\\", "/")),
		),
	);
	const pending = new Set(["main.tex"]),
		names = new Set<string>();
	for (const file of pending) {
		const text = (await readFile(join(root, file), "utf8")).replace(/%.*/g, "");
		for (const match of text.matchAll(
			/\\(documentclass|LoadClass|usepackage|RequirePackage|bibliographystyle|include|input|set(?:CJK)?(?:main|sans|mono)font)\s*(?:\[([^\]]*)\]\s*)?\{([^{}]+)\}/g,
		)) {
			const [, cmd = "", options = "", value = ""] = match;
			const ext = extensions[cmd];
			for (let part of value.split(",")) {
				part = part.trim().replace(/^\.\//, "");
				if (!ext) {
					const found = findFont(catalog, part);
					if (found && !files.has(found.filename)) names.add(found.pkg.name);
					continue;
				}
				const path = part.endsWith(`.${ext}`) ? part : `${part}.${ext}`;
				if (files.has(path)) {
					if (ext !== "bst") pending.add(path);
					continue;
				}
				if (ext === "tex") continue;
				const pkg = catalog.resolve(path);
				if (!pkg) continue;
				names.add(pkg.name);
				if (
					pkg.name === "ctex" &&
					(/fontset\s*=\s*fandol/.test(options) ||
						(!system &&
							!/fontset\s*=|nofonts|winfonts|adobefonts/.test(options)))
				)
					names.add("fandol");
			}
		}
	}
	return plan(catalog, names);
}
