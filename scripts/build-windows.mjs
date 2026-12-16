// Run from x64 Developer PowerShell with MSVC and the Windows SDK.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { buildDesktop } from "./build-desktop.mjs";

const bin = process.env.LEAF_UCRT_BIN ?? "C:/msys64/ucrt64/bin";

function stagePrograms(stage) {
	const live = process.env.LEAF_LIVE_DIR ?? "out/win/ucrt64";
	const tools = process.env.LEAF_TOOLS_DIR ?? "out/win/inputs/tools";
	const objdump = process.env.LEAF_OBJDUMP ?? join(bin, "objdump.exe");
	const dest = join(stage, "bin");
	const lib = join(stage, "lib");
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

buildDesktop(stagePrograms, join(bin, "xz.exe"));
