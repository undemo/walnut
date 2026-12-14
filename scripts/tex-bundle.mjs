import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs } from "node:util";

// Tectonic directory bundles resolve by basename; kpathsea supplies TeX Live's search order.
const windows = process.platform === "win32";
const format = "\\input xelatex.ini\n";

function collect(dir, entries, root = true) {
	for (const item of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, item.name);
		if (item.isDirectory()) {
			if (windows && root && ["doc", "source"].includes(item.name)) continue;
			collect(path, entries, false);
			continue;
		}
		if (
			item.name.endsWith(".fmt") ||
			item.name.endsWith(".log") ||
			(!item.isFile() &&
				!(
					item.isSymbolicLink() &&
					statSync(path, { throwIfNoEntry: false })?.isFile()
				))
		)
			continue;
		const key = windows ? item.name.toLowerCase() : item.name;
		const previous = entries.get(key);
		if (previous) previous.path = null;
		else entries.set(key, { name: item.name, path });
	}
}
function files(roots, kpsewhich) {
	const entries = new Map();
	for (const root of roots) collect(root, entries);
	const duplicates = [];
	const selected = new Map();
	for (const { name, path } of entries.values()) {
		if (!path) duplicates.push(name);
		else selected.set(name, path);
	}
	// Keep even long Windows filenames below CreateProcess's command line limit.
	const batch = windows ? 64 : 300;
	for (let i = 0; i < duplicates.length; i += batch) {
		const args = duplicates.slice(i, i + batch);
		if (windows) args.unshift("-engine=xetex");
		const result = spawnSync(kpsewhich, args, {
			encoding: "utf8",
		});
		if (result.error) throw result.error;
		// The exit status counts missing names in this batch.
		if (result.signal || result.stderr.trim())
			throw new Error(result.stderr || String(result.signal));
		for (const path of result.stdout.trim().split(/\r?\n/))
			if (isAbsolute(path)) selected.set(basename(path), path);
	}
	return selected;
}

function populate(dest, id) {
	const roots = [
		"/usr/share/texlive/texmf-dist",
		"/usr/share/texmf",
		"/var/lib/texmf",
	];
	for (const [name, path] of files(roots, "kpsewhich"))
		symlinkSync(path, join(dest, name));
	writeFileSync(join(dest, "tectonic-format-latex.tex"), format);
	writeFileSync(join(dest, "SHA256SUM"), `${id}\n`);
}

function windowsBundle() {
	const { values } = parseArgs({
		options: {
			kpsewhich: { type: "string", default: "kpsewhich.exe" },
			dest: { type: "string", default: "out/win/stage/tex" },
		},
	});
	const roots = new Set();
	for (const key of [
		"TEXMFDIST",
		"TEXMFLOCAL",
		"TEXMFSYSVAR",
		"TEXMFSYSCONFIG",
	]) {
		const path = execFileSync(values.kpsewhich, [`-var-value=${key}`], {
			encoding: "utf8",
		}).trim();
		if (path && existsSync(path)) roots.add(resolve(path));
	}
	const selected = files(roots, values.kpsewhich);
	if (!selected.has("xelatex.ini")) throw new Error("Missing xelatex.ini");
	selected.delete("tectonic-format-latex.tex");
	selected.delete("SHA256SUM");
	const digest = createHash("sha256").update(format);
	for (const name of [...selected.keys()].sort()) {
		const hash = createHash("sha256")
			.update(readFileSync(selected.get(name)))
			.digest("hex");
		digest.update(JSON.stringify([name, hash]));
	}
	const id = digest.digest("hex");
	const dest = resolve(values.dest);
	const marker = join(dest, "SHA256SUM");
	if (existsSync(marker) && readFileSync(marker, "utf8").trim() === id) return;
	mkdirSync(dirname(dest), { recursive: true });
	const temp = mkdtempSync(join(dirname(dest), "tex-"));
	try {
		for (const [name, path] of selected) copyFileSync(path, join(temp, name));
		writeFileSync(join(temp, "tectonic-format-latex.tex"), format);
		writeFileSync(join(temp, "SHA256SUM"), `${id}\n`);
		renameSync(temp, dest);
	} finally {
		rmSync(temp, { recursive: true, force: true });
	}
}

function unixBundle() {
	const id = createHash("sha256")
		.update(execFileSync("dpkg-query", ["-W"]))
		.digest("hex");
	const base = "/cache/leaf-p1-bundles",
		current = "/cache/leaf-p1-bundle";
	const bundle = join(base, id);
	if (!existsSync(bundle)) {
		mkdirSync(base, { recursive: true });
		const temp = mkdtempSync(join(base, "build-"));
		try {
			populate(temp, id);
			try {
				renameSync(temp, bundle);
			} catch (error) {
				if (!existsSync(bundle)) throw error;
			}
		} finally {
			rmSync(temp, { recursive: true, force: true });
		}
	}
	if (
		!existsSync(current) ||
		readFileSync(join(current, "SHA256SUM"), "utf8").trim() !== id
	) {
		const dir = mkdtempSync(join(base, "link-"));
		try {
			const link = join(dir, "current");
			symlinkSync(bundle, link);
			renameSync(link, current);
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
}

if (windows) windowsBundle();
else unixBundle();
