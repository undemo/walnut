import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";

const windows = process.platform === "win32";
const stage = resolve(
	process.argv[2] ?? (windows ? "out/win/stage" : "out/mac/stage"),
);
const msvcTarget = "x86_64-pc-windows-msvc";
const cargoDir = resolve(process.env.CARGO_TARGET_DIR ?? "target");
const options = { stdio: "inherit" };

function pnpm(cwd, ...args) {
	if (!windows) return execFileSync("pnpm", args, { ...options, cwd });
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
			...(windows ? ["--target", msvcTarget] : []),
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
		windows
			? join(cargoDir, msvcTarget, "release", "leaf_node.dll")
			: join(cargoDir, "release", "libleaf_node.dylib"),
		join(native, "leaf.node"),
	);
}

function stageElectron() {
	const source = "scripts/electron";
	const manifest = JSON.parse(
		readFileSync(join(source, "package.json"), "utf8"),
	);
	if (process.env.ELECTRON_DIST)
		manifest.build.electronDist = process.env.ELECTRON_DIST;
	manifest.build.directories = { app: ".", output: resolve("dist") };
	writeFileSync(join(stage, "package.json"), JSON.stringify(manifest, null, 2));
	for (const file of ["main.js", "preload.cjs"])
		copyFileSync(join(source, file), join(stage, file));
}

export function buildDesktop(stagePrograms, xz = "xz") {
	buildNative();
	pnpm(".", "install", "--frozen-lockfile");
	stageElectron();
	const seed = join(stage, "tex-base-2026");
	if (!existsSync(join(seed, "bin")))
		execFileSync(process.execPath, ["scripts/tex.mjs", "--seed", seed], {
			...options,
			env: { ...process.env, LEAF_XZ: xz },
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
	for (const name of ["bin", "lib", "web"])
		rmSync(join(stage, name), { recursive: true, force: true });
	mkdirSync(join(stage, "bin"), { recursive: true });
	stagePrograms(stage);
	execFileSync(process.execPath, ["scripts/build-web.mjs"], {
		...options,
		env: { ...process.env, LEAF_WEB_DIR: join(stage, "web") },
	});
	// NSIS cannot include templates from deeply nested package manager caches.
	mkdirSync("out/builder", { recursive: true });
	writeFileSync(
		"out/builder/package.json",
		JSON.stringify({
			private: true,
			dependencies: { "electron-builder": "26.18.1" },
		}),
	);
	pnpm(
		"out/builder",
		"--ignore-workspace",
		"--config.node-linker=hoisted",
		"install",
		"--no-frozen-lockfile",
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
	reportSizes();
}
function size(path) {
	const info = lstatSync(path);
	return info.isDirectory()
		? readdirSync(path).reduce((sum, file) => sum + size(join(path, file)), 0)
		: info.size;
}
function report(name, bytes) {
	console.log(`${name}: ${(bytes / 1024 / 1024).toFixed(1)} MiB`);
}
function reportSizes() {
	const unpacked = resolve(
		windows ? "dist/win-unpacked" : "dist/mac-arm64/walnut.app",
	);
	const app = join(
		unpacked,
		windows ? "resources/app" : "Contents/Resources/app",
	);
	for (const name of readdirSync(app)) report(name, size(join(app, name)));
	const programs = join(app, "bin");
	for (const file of readdirSync(programs)) {
		const bytes = size(join(programs, file));
		if (bytes >= 10 * 1024 * 1024) report(`  bin/${file}`, bytes);
	}
	report("Electron", size(unpacked) - size(app));
	report("Installed", size(unpacked));
	for (const file of readdirSync("dist").filter((f) =>
		f.endsWith(windows ? ".exe" : ".dmg"),
	))
		report(file, size(join("dist", file)));
}
