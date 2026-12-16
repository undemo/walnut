// Run the release build from x64 Developer PowerShell on Windows with MSVC and the Windows SDK.
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const stage = resolve(process.argv[2] ?? "out/win/stage");
const msvcTarget = "x86_64-pc-windows-msvc";
const cargoDir = resolve(process.env.CARGO_TARGET_DIR ?? "target");
const bin = process.env.LEAF_UCRT_BIN ?? "C:/msys64/ucrt64/bin";
const options = { stdio: "inherit" };

function pnpm(cwd, ...args) {
	execFileSync("cmd.exe", ["/d", "/c", "pnpm.cmd", ...args], {
		...options,
		cwd,
	});
}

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

function stagePrograms() {
	const live = process.env.LEAF_LIVE_DIR ?? "out/win/ucrt64";
	const tools = process.env.LEAF_TOOLS_DIR ?? "out/win/inputs/tools";
	const objdump = process.env.LEAF_OBJDUMP ?? join(bin, "objdump.exe");
	const dest = join(stage, "bin");
	const lib = join(stage, "lib");
	for (const path of [dest, lib, join(stage, "web")])
		rmSync(path, { recursive: true, force: true });
	mkdirSync(dest, { recursive: true });
	copyFileSync(join(bin, "../share/misc/magic.mgc"), join(dest, "magic.mgc"));

	// Share MSYS2 runtime libraries across the engine and the image tools.
	const files = new Set([
		join(live, "texpresso.exe"),
		join(live, "texpresso-xetex.exe"),
		process.env.LEAF_TECTONIC ?? join(tools, "tectonic", "tectonic.exe"),
		process.env.LEAF_MUTOOL ?? join(bin, "mutool.exe"),
		...["file", "vips", "vipsheader", "rsvg-convert", "xz"].map((name) =>
			join(bin, `${name}.exe`),
		),
	]);
	const modules = readdirSync(join(bin, "../lib")).find((name) =>
		name.startsWith("vips-modules-"),
	);
	const plugins = join(lib, modules);
	mkdirSync(plugins, { recursive: true });
	for (const plugin of ["vips-heif.dll", "vips-poppler.dll"])
		files.add(join(bin, "../lib", modules, plugin));
	for (const source of files) {
		const name = basename(source);
		const target = join(
			basename(dirname(source)) === modules ? plugins : dest,
			name,
		);
		if (existsSync(target)) continue;
		copyFileSync(source, target);
		const imports = execFileSync(objdump, ["-p", source], {
			encoding: "utf8",
			maxBuffer: 32 * 1024 * 1024,
		});
		const dlls = [...imports.matchAll(/DLL Name:\s*(\S+\.dll)/gi)].map(
			(m) => m[1],
		);
		// MSYS2's SDL2 compatibility layer loads SDL3 dynamically.
		if (name.toLowerCase() === "sdl2.dll") dlls.push("SDL3.dll");
		for (const dll of dlls) {
			const path = [dirname(source), bin]
				.map((dir) => join(dir, dll))
				.find(existsSync);
			if (path) files.add(path);
		}
	}
}

function stageElectron() {
	const source = "scripts/electron";
	const manifest = JSON.parse(
		readFileSync(join(source, "package.json"), "utf8"),
	);
	manifest.build.directories = { app: ".", output: resolve("dist") };
	writeFileSync(join(stage, "package.json"), JSON.stringify(manifest, null, 2));
	for (const file of ["main.js", "preload.cjs"])
		copyFileSync(join(source, file), join(stage, file));
}

buildNative();
pnpm(".", "install", "--frozen-lockfile");
stageElectron();
const seed = join(stage, "tex-base-2026");
if (!existsSync(join(seed, "bin")))
	execFileSync(process.execPath, ["scripts/tex.mjs", "--seed", seed], {
		...options,
		env: { ...process.env, LEAF_XZ: join(bin, "xz.exe") },
	});
execFileSync(
	process.execPath,
	[
		"scripts/build-server.mjs",
		"packages/server/src/index.ts",
		join(stage, "app", "main.js"),
	],
	options,
);
stagePrograms();
execFileSync(process.execPath, ["scripts/build-web.mjs"], {
	...options,
	env: { ...process.env, LEAF_WEB_DIR: join(stage, "web") },
});
// NSIS cannot include templates from deeply nested package manager caches.
mkdirSync("out/builder", { recursive: true });
pnpm(
	"out/builder",
	"--ignore-workspace",
	"--config.node-linker=hoisted",
	"add",
	"--save-exact",
	"electron-builder@26.18.1",
);
execFileSync(
	process.execPath,
	[
		resolve("out/builder/node_modules/electron-builder/cli.js"),
		"--publish",
		"never",
	],
	{ ...options, cwd: stage },
);
function size(path) {
	const info = statSync(path);
	return info.isDirectory()
		? readdirSync(path).reduce((sum, file) => sum + size(join(path, file)), 0)
		: info.size;
}
function report(name, bytes) {
	console.log(`${name}: ${(bytes / 1024 / 1024).toFixed(1)} MiB`);
}
const unpacked = resolve("dist/win-unpacked");
const app = join(unpacked, "resources/app");
for (const name of readdirSync(app)) report(name, size(join(app, name)));
const programs = join(app, "bin");
for (const file of readdirSync(programs)) {
	const bytes = size(join(programs, file));
	if (bytes >= 10 * 1024 * 1024) report(`  bin/${file}`, bytes);
}
report("Electron", size(unpacked) - size(app));
report("Installed", size(unpacked));
for (const file of readdirSync("dist").filter((f) => f.endsWith(".exe")))
	report(file, size(join("dist", file)));
