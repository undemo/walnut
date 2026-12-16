import { hash } from "node:crypto";
import {
	link,
	mkdir,
	mkdtemp,
	readFile,
	rm,
	rmdir,
	writeFile,
} from "node:fs/promises";
import { basename, join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { entries } from "tar";
import writeAtomic from "write-file-atomic";
import { fileOwners, type TexPackage } from "./catalog.ts";
import { noto, pdfFontMap, type SystemFont } from "./fonts.ts";
import { IntegrityError, unpack } from "./mirror.ts";

export interface Installed extends TexPackage {
	bytes: number;
	folder: string;
}

export async function extract(
	file: string,
	folder: string,
	pkg: TexPackage,
): Promise<Installed> {
	const selected = new Set(
		Array.from(fileOwners([pkg]).values(), (v) => v.path),
	);
	const files: string[] = [];
	let bytes = 0;
	await unpack(file, async (stream) => {
		for await (const entry of entries(stream, { strict: true })) {
			if (!selected.has(entry.path)) continue;
			const name = posix.basename(entry.path);
			if (entry.type !== "File")
				throw new IntegrityError(`无效的 TeX 文件 ${name}`);
			await writeFile(join(folder, name), entry.body, { flag: "wx" });
			files.push(entry.path);
			bytes += entry.size;
		}
	});
	if (files.length !== selected.size)
		throw new IntegrityError(`${pkg.name} 归档和索引不一致`);
	return { ...pkg, files, bytes, folder: basename(folder) };
}

// Both kpathsea clients and the Tectonic directory bundle can use a single flat view.
const config = `${[
	"TEXMF = $TEXMFCNF",
	"TEXMFDBS = $TEXMF",
	"DVIPDFMXINPUTS = $TEXMF",
	"openout_any = p",
	"shell_escape = f",
	..."TEXINPUTS TFMFONTS VFFONTS TEXFONTMAPS TEXPSHEADERS AFMFONTS T1FONTS TTFONTS OPENTYPEFONTS ENCFONTS CMAPFONTS SFDFONTS FONTCIDMAPS BIBINPUTS BSTINPUTS"
		.split(" ")
		.map((name) => `${name} = .;$TEXMF`),
].join("\n")}\n`;

async function writeView(
	root: string,
	view: string,
	packages: Installed[],
	base: string,
	system: SystemFont | undefined,
) {
	const owners = fileOwners(packages);
	const names: string[] = [];
	for (const { pkg, path } of owners.values()) {
		const name = posix.basename(path);
		names.push(name);
		const source = join(root, pkg.folder, name);
		if (name === "ctexopts.cfg") {
			// ctex reads its defaults before explicit document options.
			const options = await readFile(source, "utf8");
			await writeFile(
				join(view, name),
				options +
					"\n\\ctex_set:nn { option } { fontset = " +
					(system ?? "fandol") +
					" }\n",
			);
		} else await link(source, join(view, name));
	}
	const maps = new Set(["ps2pk35.map", ...packages.flatMap((p) => p.maps)]);
	const fonts = await Promise.all(
		[...maps]
			.filter((m) => names.includes(m))
			.map((m) => readFile(join(view, m), "utf8")),
	);
	const shared = {
		...(system === "noto" ? { "ctex-fontset-noto.def": noto } : {}),
		"pdftex.map": pdfFontMap(names, fonts),
		"kanjix.map": "% No default Japanese mappings\n",
		"texmf.cnf": config,
		"tectonic-format-latex.tex": "\\input xelatex.ini\n",
		SHA256SUM: `${base}\n`,
	};
	for (const [name, data] of Object.entries(shared)) {
		await writeFile(join(view, name), data, { flag: "wx" });
		names.push(name);
	}
	await mkdir(join(view, "readers"));
	await writeFile(
		join(view, "ls-R"),
		"% ls-R -- filename database for kpathsea; do not change this line.\n./:\n" +
			names.join("\n") +
			"\n",
	);
	await writeFile(join(view, "installed.json"), JSON.stringify(packages));
}

export function fingerprint(
	packages: TexPackage[],
	system: SystemFont | undefined,
) {
	return hash(
		"sha256",
		JSON.stringify([
			"pdftex.map-v2",
			system === "noto" ? noto : system,
			...packages.map((p) => p.checksum),
		]),
	);
}

export interface Current {
	view: string;
	bundle: string;
	base: string;
}

/** Switch both engines in one rename. Active readers keep the old hard links. */
export async function publish(
	root: string,
	packages: Installed[],
	base: string,
	system: SystemFont | undefined,
) {
	const view = await mkdtemp(join(root, "view-"));
	const current: Current = {
		view: basename(view),
		base,
		bundle: process.platform === "win32" ? pathToFileURL(view).href : view,
	};
	try {
		await writeView(root, view, packages, base, system);
		await writeAtomic(join(root, "current.json"), JSON.stringify(current));
		return current;
	} catch (error) {
		await rm(view, { recursive: true, force: true });
		throw error;
	}
}

export async function retire(root: string, current: Current) {
	const view = join(root, current.view);
	await writeFile(join(view, "retired"), "");
	try {
		await rmdir(join(view, "readers"));
	} catch (error) {
		if (
			["ENOTEMPTY", "ENOENT", "EEXIST"].includes(
				(error as NodeJS.ErrnoException).code ?? "",
			)
		)
			return;
		throw error;
	}
	await rm(view, { recursive: true, force: true });
}
