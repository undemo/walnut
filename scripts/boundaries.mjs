import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, realpathSync } from "node:fs";
import { relative, resolve } from "node:path";
import ts from "typescript";

const allowed = {
	web: ["@leaf/protocol"],
	protocol: [],
	"workspace-port": ["@leaf/protocol"],
	agent: ["@leaf/protocol", "@leaf/workspace-port"],
	bilingual: ["@leaf/protocol", "@leaf/workspace-port"],
};
function checkImport(id, file) {
	const from = relative(resolve("packages"), file).split("/")[0];
	const resolved = ts.resolveModuleName(
		id,
		file,
		{ moduleResolution: ts.ModuleResolutionKind.Bundler },
		ts.sys,
	).resolvedModule?.resolvedFileName;
	const path =
		resolved && relative(resolve("packages"), realpathSync(resolved));
	const internal =
		id.startsWith("@leaf/") ||
		(path && !path.startsWith("..") && !path.startsWith(`${from}/`));
	const pi =
		id.startsWith("@earendil-works/") || path?.includes("/@earendil-works/");
	if ((internal && !allowed[from].includes(id)) || (pi && from !== "agent")) {
		throw new Error(`${relative(".", file)} cannot import ${id}`);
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
for (const name of Object.keys(allowed)) {
	const dir = resolve("packages", name);
	const file = resolve(dir, "package.json");
	const manifest = JSON.parse(readFileSync(file, "utf8"));
	for (const field of [
		"dependencies",
		"devDependencies",
		"peerDependencies",
		"optionalDependencies",
	])
		for (const id of Object.keys(manifest[field] ?? {})) checkImport(id, file);
	files(dir);
	console.log(`@leaf/${name} dependency boundary passed`);
}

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
