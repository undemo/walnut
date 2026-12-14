// Run the release build from x64 Developer PowerShell on Windows with MSVC and the Windows SDK.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	copyFileSync,
	cpSync,
	existsSync,
	globSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const stage = resolve(process.argv[2] ?? "out/win/stage");
const msvcTarget = "x86_64-pc-windows-msvc";
const cargoDir = resolve(process.env.CARGO_TARGET_DIR ?? "target");
const cache = join(process.env.LOCALAPPDATA, "LeafBuild");
const store = join(cache, "pnpm-store");
const options = { stdio: "inherit" };

function buildNative() {
	execFileSync(
		"cargo",
		[
			"build",
			"--target",
			msvcTarget,
			"--locked",
			"--release",
			"-p",
			"leaf-node",
		],
		{ ...options, env: { ...process.env, CARGO_TARGET_DIR: cargoDir } },
	);
	const native = join(stage, "native");
	mkdirSync(native, { recursive: true });
	copyFileSync(
		join(cargoDir, msvcTarget, "release", "leaf_node.dll"),
		join(native, "leaf.node"),
	);
}

function stageLaunchers() {
	for (const file of ["start-windows.bat", "start-windows.ps1"]) {
		copyFileSync(join("scripts/windows", file), join(stage, file));
	}
}

function stageTex() {
	// Live reads a relocatable TeX Live tree. FullBuild uses a flat Tectonic bundle.
	const root = process.env.LEAF_TEXLIVE_DIR ?? join(cache, "tools", "tl22");
	const texlive = join(stage, "texlive");
	cpSync(root, texlive, { recursive: true, dereference: true });
	const kpsewhich =
		process.env.LEAF_KPSEWHICH ??
		globSync("bin/*/kpsewhich.exe", { cwd: texlive })[0];
	const platform = basename(dirname(kpsewhich));
	const bin = join(texlive, "bin", platform);
	const tex = join(stage, "tex");
	const bundle = join(tex, "build");
	mkdirSync(tex, { recursive: true });
	execFileSync(
		process.execPath,
		[
			resolve("scripts/tex-bundle.mjs"),
			"--kpsewhich",
			join(bin, "kpsewhich.exe"),
			"--dest",
			bundle,
		],
		{ ...options, cwd: tex, env: { ...process.env, TEXMFHOME: tex } },
	);
	const id = readFileSync(join(bundle, "SHA256SUM"), "utf8").trim();
	renameSync(bundle, join(tex, id));
	return { id, platform };
}

async function buildServer({ id, platform }) {
	const { build } = await import("esbuild");
	const app = join(stage, "app");
	const entry = join(app, "src", "main.js");
	await build({
		entryPoints: ["packages/server/src/main.ts"],
		outfile: entry,
		bundle: true,
		platform: "node",
		target: "node24",
		format: "esm",
		// CommonJS dependencies use require and write-file-atomic uses __filename.
		banner: {
			js: `import { createRequire as leafRequire } from "node:module";
import { resolve as leafResolve } from "node:path";
import { pathToFileURL as leafFileURL } from "node:url";
const require = leafRequire(import.meta.url);
const __dirname = import.meta.dirname;
const __filename = import.meta.filename;
const leafRoot = leafResolve(import.meta.dirname, "../..");
const texBin = leafResolve(leafRoot, "texlive/bin/${platform}");
process.env.LEAF_NATIVE_PATH = leafResolve(leafRoot, "native/leaf.node");
process.env.LEAF_TEXPRESSO = leafResolve(leafRoot, "live/texpresso.exe");
process.env.LEAF_WEB_DIR ??= leafResolve(leafRoot, "web");
process.env.LEAF_TEX_BUNDLE = leafResolve(leafRoot, "tex/${id}");
process.env.LEAF_TEX_BUNDLE_URL = leafFileURL(process.env.LEAF_TEX_BUNDLE).href;
process.env.LEAF_BIBER = leafResolve(leafRoot, "tools/biber/biber.exe");
process.env.LEAF_XDVIPDFMX = leafResolve(texBin, "xdvipdfmx.exe");
process.env.PATH = texBin + ";" + process.env.PATH;
process.env.XDG_CACHE_HOME ??= leafResolve(process.env.LOCALAPPDATA, "Leaf/cache");
process.env.TECTONIC_CACHE_DIR = leafResolve(process.env.XDG_CACHE_HOME, "tectonic/${id}");`,
		},
	});
	writeFileSync(join(app, "package.json"), '{"type":"module"}\n');
	execFileSync(process.execPath, ["--check", entry], options);
}

function stagePrograms() {
	const live = process.env.LEAF_LIVE_DIR ?? "out/win/ucrt64";
	const tools = process.env.LEAF_TOOLS_DIR ?? "out/win/inputs/tools";
	const bin = process.env.LEAF_UCRT_BIN ?? "C:/msys64/ucrt64/bin";
	const objdump = process.env.LEAF_OBJDUMP ?? join(bin, "objdump.exe");

	function install(directory, programs, searchDirs = []) {
		const dest = join(stage, directory);
		mkdirSync(dest, { recursive: true });
		const files = new Map(Object.entries(programs));
		for (const [name, source] of files) {
			copyFileSync(source, join(dest, name));
			const imports = execFileSync(objdump, ["-p", source], {
				encoding: "utf8",
				maxBuffer: 32 * 1024 * 1024,
			});
			const dlls = [...imports.matchAll(/DLL Name:\s*(\S+\.dll)/gi)].map(
				(match) => match[1],
			);
			// MSYS2's SDL2 compatibility layer loads SDL3 dynamically.
			if (name.toLowerCase() === "sdl2.dll") dlls.push("SDL3.dll");
			for (const dll of dlls) {
				if (files.has(dll)) continue;
				const path = [dirname(source), ...searchDirs]
					.map((dir) => join(dir, dll))
					.find(existsSync);
				if (path) files.set(dll, path);
			}
		}
	}
	install(
		"live",
		{
			"texpresso.exe": join(live, "texpresso.exe"),
			"texpresso-xetex.exe": join(live, "texpresso-xetex.exe"),
		},
		[bin],
	);
	for (const [dir, name] of [
		["tectonic", "tectonic"],
		["biber", "biber"],
		["mupdf", "mutool"],
	]) {
		const exe = `${name}.exe`;
		install(join("tools", dir), {
			[exe]: process.env[`LEAF_${name.toUpperCase()}`] ?? join(tools, dir, exe),
		});
	}
}

async function stageRuntime() {
	const name = "node-v24.12.0-win-x64";
	const archive = process.env.LEAF_NODE_ZIP ?? join(cache, `${name}.zip`);
	const download = !process.env.LEAF_NODE_ZIP && !existsSync(archive);
	let bytes;
	if (download) {
		const response = await fetch(
			`https://nodejs.org/download/release/v24.12.0/${name}.zip`,
		);
		if (!response.ok)
			throw new Error(`Node.js download failed: ${response.status}`);
		bytes = await response.bytes();
	} else {
		bytes = readFileSync(archive);
	}
	const sha256 =
		"9c125f61ae947b52e779095830f9cac267846a043ef7192183c84016aaad2812";
	if (createHash("sha256").update(bytes).digest("hex") !== sha256)
		throw new Error(`Invalid SHA-256 for ${archive}`);
	if (download) writeFileSync(archive, bytes);
	const runtime = join(stage, "runtime");
	mkdirSync(runtime, { recursive: true });
	execFileSync(
		"tar",
		[
			"-xf",
			archive,
			"-C",
			runtime,
			"--strip-components",
			"1",
			`${name}/node.exe`,
			`${name}/LICENSE`,
		],
		options,
	);
}

mkdirSync(cache, { recursive: true });
buildNative();
execFileSync(
	"cmd.exe",
	["/d", "/c", "pnpm.cmd", "install", "--frozen-lockfile"],
	{
		...options,
		env: { ...process.env, npm_config_store_dir: store },
	},
);
await buildServer(stageTex());
await stageRuntime();
stagePrograms();
execFileSync(process.execPath, ["scripts/build-web.mjs"], {
	...options,
	env: { ...process.env, LEAF_WEB_DIR: join(stage, "web") },
});
stageLaunchers();
console.log(stage);
