// Run the release build from x64 Developer PowerShell on Windows with MSVC and the Windows SDK.
import { execFileSync } from "node:child_process";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";

const stage = resolve(process.argv[2] ?? "out/win/stage");
const msvcTarget = "x86_64-pc-windows-msvc";
const cargoDir = resolve(process.env.CARGO_TARGET_DIR ?? "target");
const cache = join(process.env.LOCALAPPDATA, "LeafBuild");
const store = join(cache, "pnpm-store");
const options = { stdio: "inherit" };

function pnpm(cwd, ...args) {
	execFileSync("cmd.exe", ["/d", "/c", "pnpm.cmd", ...args], {
		...options,
		cwd,
		env: { ...process.env, npm_config_store_dir: store },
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
	install("tools/xz", { "xz.exe": join(bin, "xz.exe") });
	for (const [dir, name] of [
		["tectonic", "tectonic"],
		["mupdf", "mutool"],
	]) {
		const exe = `${name}.exe`;
		install(join("tools", dir), {
			[exe]: process.env[`LEAF_${name.toUpperCase()}`] ?? join(tools, dir, exe),
		});
	}
}

function stageElectron() {
	const source = "scripts/windows/electron";
	const manifest = JSON.parse(
		readFileSync(join(source, "package.json"), "utf8"),
	);
	manifest.build.directories = { app: ".", output: resolve("dist") };
	writeFileSync(join(stage, "package.json"), JSON.stringify(manifest, null, 2));
	copyFileSync(join(source, "main.js"), join(stage, "main.js"));
}

mkdirSync(cache, { recursive: true });
buildNative();
pnpm(".", "install", "--frozen-lockfile");
stageElectron();
execFileSync(
	process.execPath,
	["scripts/tex.mjs", "--seed", join(stage, "tex-base-2026")],
	{
		...options,
		env: {
			...process.env,
			LEAF_XZ: join(
				process.env.LEAF_UCRT_BIN ?? "C:/msys64/ucrt64/bin",
				"xz.exe",
			),
		},
	},
);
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
pnpm(stage, "dlx", "electron-builder@26.18.1", "--publish", "never");
console.log(resolve("dist/walnut.exe"));
