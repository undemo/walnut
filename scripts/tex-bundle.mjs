import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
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
import { basename, join } from "node:path";

// Tectonic directory bundles resolve by basename; kpathsea supplies TeX Live's search order.
const id = createHash("sha256")
	.update(execFileSync("dpkg-query", ["-W"]))
	.digest("hex");
const base = "/cache/leaf-p1-bundles",
	current = "/cache/leaf-p1-bundle";
const bundle = join(base, id);
function collect(dir, entries) {
	for (const item of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, item.name);
		if (item.isDirectory()) {
			collect(path, entries);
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
		entries.set(item.name, entries.has(item.name) ? null : path);
	}
}
function populate(dest) {
	const entries = new Map();
	for (const root of [
		"/usr/share/texlive/texmf-dist",
		"/usr/share/texmf",
		"/var/lib/texmf",
	])
		collect(root, entries);
	const duplicates = [];
	for (const [name, path] of entries) {
		if (!path) {
			duplicates.push(name);
			continue;
		}
		symlinkSync(path, join(dest, name));
	}
	for (let i = 0; i < duplicates.length; i += 300) {
		const result = spawnSync("kpsewhich", duplicates.slice(i, i + 300), {
			encoding: "utf8",
		});
		if (result.error) throw result.error;
		// The exit status counts missing names in this batch.
		if (result.signal || result.stderr.trim())
			throw new Error(result.stderr || String(result.signal));
		for (const path of result.stdout.trim().split("\n"))
			if (path.startsWith("/")) symlinkSync(path, join(dest, basename(path)));
	}
	writeFileSync(
		join(dest, "tectonic-format-latex.tex"),
		"\\input xelatex.ini\n",
	);
	writeFileSync(join(dest, "SHA256SUM"), `${id}\n`);
}
if (!existsSync(bundle)) {
	mkdirSync(base, { recursive: true });
	const temp = mkdtempSync(join(base, "build-"));
	try {
		populate(temp);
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
