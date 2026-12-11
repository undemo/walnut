import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";

const web = resolve("packages/web");
function checkImport(id, file) {
	const resolved = ts.resolveModuleName(
		id,
		file,
		{ moduleResolution: ts.ModuleResolutionKind.Bundler },
		ts.sys,
	).resolvedModule?.resolvedFileName;
	const path =
		resolved && relative(resolve("packages"), realpathSync(resolved));
	if (
		(id.startsWith("@leaf/") && id !== "@leaf/protocol") ||
		(path &&
			!path.startsWith("..") &&
			!path.startsWith("web/") &&
			id !== "@leaf/protocol")
	) {
		throw new Error(
			`${relative(".", file)} imports ${id}; @leaf/web may only import @leaf/protocol`,
		);
	}
}
function inspect(file) {
	const ast = ts.createSourceFile(
		file,
		readFileSync(file, "utf8"),
		ts.ScriptTarget.Latest,
		true,
	);
	function visit(node) {
		if (ts.isStringLiteralLike(node)) {
			const parent = node.parent;
			if (
				ts.isImportDeclaration(parent) ||
				ts.isExportDeclaration(parent) ||
				ts.isExternalModuleReference(parent) ||
				(ts.isLiteralTypeNode(parent) && ts.isImportTypeNode(parent.parent)) ||
				(ts.isCallExpression(parent) &&
					(parent.expression.kind === ts.SyntaxKind.ImportKeyword ||
						parent.expression.getText() === "require"))
			)
				checkImport(node.text, file);
		}
		ts.forEachChild(node, visit);
	}
	visit(ast);
}
function files(dir) {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const file = resolve(dir, entry.name);
		if (entry.isDirectory() && entry.name !== "node_modules") files(file);
		else if (/\.[cm]?[tj]sx?$/.test(file)) inspect(file);
	}
}
const manifest = JSON.parse(readFileSync(resolve(web, "package.json"), "utf8"));
for (const field of [
	"dependencies",
	"devDependencies",
	"peerDependencies",
	"optionalDependencies",
])
	for (const id of Object.keys(manifest[field] ?? {}))
		checkImport(id, resolve(web, "package.json"));
files(web);
console.log("@leaf/web dependency boundary passed");

const metadata = JSON.parse(
	execFileSync(
		"cargo",
		["metadata", "--locked", "--no-deps", "--format-version=1"],
		{ encoding: "utf8" },
	),
);
const core = metadata.packages.find((pkg) => pkg.name === "leaf-core");
for (const dependency of core.dependencies) {
	if (
		dependency.kind !== "dev" &&
		!["serde", "thiserror"].includes(dependency.name)
	)
		throw new Error(
			`Review ${dependency.name} before adding it to the I/O-free leaf-core crate`,
		);
}
console.log("leaf-core dependency boundary passed");
