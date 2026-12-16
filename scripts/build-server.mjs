import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { build } from "esbuild";
import ts from "typescript";

// pi-ai hides Node-only imports from browser bundlers. Expose their literal
// paths to esbuild so every flow resolves next to its source, not the executable.
const piNodeImports = {
	name: "pi-node-imports",
	setup(builder) {
		builder.onLoad(
			{ filter: /[\\/]pi-ai[\\/]dist[\\/].*\.js$/ },
			({ path }) => ({
				contents: readFileSync(path, "utf8")
					.replace(
						/\b(?:importOAuthModule|importNodeOnlyApi)\("(\.\.?\/[^"]+)\.ts"\)/g,
						'import("$1.js")',
					)
					.replace(/importNodeModule\(("(?:node:)[^"]+")\)/g, "import($1)")
					.replace(
						/dynamicImport\(NODE_(FS|OS|PATH)_SPECIFIER\)/g,
						(_, name) => `import("node:${name.toLowerCase()}")`,
					),
			}),
		);
	},
};

// A standalone bundle has no neighbouring JS modules. Computed specifiers
// cannot be checked at build time, so require literal package or builtin names.
function checkImports(entry) {
	const file = ts.createSourceFile(
		entry,
		readFileSync(entry, "utf8"),
		ts.ScriptTarget.Latest,
	);
	function visit(node) {
		if (
			ts.isCallExpression(node) &&
			node.expression.kind === ts.SyntaxKind.ImportKeyword
		) {
			const specifier = node.arguments[0];
			if (
				!ts.isStringLiteralLike(specifier) ||
				/^(?:\.|[\\/]|file:)/.test(specifier.text)
			) {
				throw new Error(
					`Unresolved dynamic import in ${entry}: ${node.getText(file)}`,
				);
			}
		}
		ts.forEachChild(node, visit);
	}
	visit(file);
}

const [source, entry] = process.argv.slice(2);
await build({
	plugins: [piNodeImports],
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
checkImports(entry);
const file = "descriptions.zh.json";
const translations = join("packages/server/src/services/tex", file);
if (existsSync(translations))
	copyFileSync(translations, join(dirname(entry), file));
execFileSync(process.execPath, ["--check", entry], { stdio: "inherit" });
