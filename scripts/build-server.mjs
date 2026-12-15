import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { build } from "esbuild";

const [source, entry] = process.argv.slice(2);
await build({
	entryPoints: [source],
	outfile: entry,
	bundle: true,
	platform: "node",
	target: "node24",
	format: "esm",
	// CommonJS dependencies use require and write-file-atomic uses __filename.
	banner: {
		js: `import { createRequire as leafRequire } from "node:module";
const require = leafRequire(import.meta.url);
const __dirname = import.meta.dirname;
const __filename = import.meta.filename;`,
	},
});
const file = "descriptions.zh.json";
const translations = join("packages/server/src/services/tex", file);
if (existsSync(translations))
	copyFileSync(translations, join(dirname(entry), file));
execFileSync(process.execPath, ["--check", entry], { stdio: "inherit" });
