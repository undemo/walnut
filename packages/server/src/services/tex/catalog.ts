import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";

const file = new URL("./descriptions.zh.json", import.meta.url);
const translations: Record<string, string> = existsSync(file)
	? JSON.parse(readFileSync(file, "utf8"))
	: {};
export function describe(name: string, english: string) {
	return Object.hasOwn(translations, name)
		? translations[name] || english
		: english;
}

export const basePackages = [
	"latex",
	"tex-ini-files",
	"l3kernel",
	"unicode-data",
	"hyphen-base",
	"cm",
	"amsfonts",
	"lm",
	"latex-fonts",
	"glyphlist",
	"dvipdfmx",
	"latexconfig",
	"xetex",
	"xetexconfig",
	"texlive-scripts",
	"graphics-def",
	"iftex",
];

export interface TexPackage {
	name: string;
	description: string;
	english?: string;
	size: number;
	checksum: string;
	files: string[];
	maps: string[];
	dependencies: string[];
	category: "fonts" | "packages" | "bibliography" | "other";
}

function category(files: string[]): TexPackage["category"] {
	if (files.some((p) => /\.(otf|ttf|ttc|pfb|tfm)$/i.test(p))) return "fonts";
	if (files.some((p) => p.endsWith(".cls"))) return "packages";
	if (files.some((p) => /\.(bst|bbx|cbx|lbx|dbx)$/.test(p)))
		return "bibliography";
	return files.some((p) => /\.(sty|cls)$/.test(p)) ? "packages" : "other";
}

// TeX Live's relocated archives omit RELOC/, others retain texmf-dist/.
function runtimeFile(path: string) {
	if (path.startsWith("texmf-dist/fonts/map/dvips/tetex/"))
		return path === "texmf-dist/fonts/map/dvips/tetex/ps2pk35.map";
	return (
		/^(?:tex\/(?:xelatex|latex|xetex|generic|plain|context)|fonts\/(?:misc|opentype|truetype|type1|tfm|vf|map|enc|cmap|sfd|cid|afm)|bibtex\/bst|dvipdfmx|makeindex)\//.test(
			path.replace(/^texmf-dist\//, ""),
		) &&
		!/(?:^|\/)\.{1,2}(?:\/|$)|[\\:\p{Cc}]|(?:\.exe|\.dll|\.bat|\.cmd|\.sh|\.pl|\.lua|\.py|\.fmt)$/iu.test(
			path,
		)
	);
}

function readPackage(record: string): TexPackage | undefined {
	const name = record.match(/^name ([\w+.-]+)$/m)?.[1];
	const size = Number(record.match(/^containersize (\d+)$/m)?.[1]);
	const checksum = record.match(/^containerchecksum ([\da-f]{128})$/m)?.[1];
	const run = record.match(/^runfiles .*\n((?: .+\n?)+)/m)?.[1];
	if (!name || !size || !checksum || !run || name.endsWith("-dev")) return;
	const files = run
		.trimEnd()
		.split("\n")
		.map((p) => p.replace(/^ (?:RELOC\/)?/, ""))
		.filter(runtimeFile);
	if (!files.length) return;
	const english = record.match(/^shortdesc (.*)$/m)?.[1] ?? "";
	return {
		name,
		size,
		checksum,
		files,
		category: category(files),
		description: describe(name, english),
		english,
		maps: Array.from(
			record.matchAll(/^execute add(?:Mixed)?Map\s+(\S+\.map)/gm),
			(m) => m[1] as string,
		),
		dependencies: Array.from(
			record.matchAll(/^depend (\S+)/gm),
			(m) => m[1] as string,
		),
	};
}

function priority(path: string) {
	const dir = path.replace(/^texmf-dist\//, "").split("/")[1];
	const rank = ["xelatex", "latex", "xetex", "generic"].indexOf(dir ?? "");
	return rank < 0 ? 4 : rank;
}

export function fileKey(filename: string) {
	return process.platform === "win32" ? filename.toLowerCase() : filename;
}

/** The two engines resolve a basename to the same installed file. */
export function fileOwners<P extends TexPackage>(packages: Iterable<P>) {
	const result = new Map<string, { pkg: P; path: string }>();
	for (const pkg of packages) {
		for (const path of pkg.files) {
			const name = posix.basename(path);
			const key = fileKey(name);
			const old = result.get(key);
			if (!old || priority(path) < priority(old.path))
				result.set(key, { pkg, path });
		}
	}
	return result;
}

export class Catalog {
	readonly packages = new Map<string, TexPackage>();
	readonly files: ReturnType<typeof fileOwners>;
	constructor(text: string) {
		if (!/^depend release\/2026$/m.test(text))
			throw Error("需要 TeX Live 2026 索引");
		for (const record of text.split(/\n\n+/)) {
			const pkg = readPackage(record);
			if (pkg) this.packages.set(pkg.name, pkg);
		}
		this.files = fileOwners(this.packages.values());
	}
	package(name: string) {
		const pkg = this.packages.get(name);
		if (!pkg) throw Error(`TeX 目录中没有 ${name}`);
		return pkg;
	}
	resolve(filename: string) {
		return this.files.get(fileKey(filename))?.pkg;
	}
}
