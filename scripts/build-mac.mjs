import { execFileSync } from "node:child_process";
import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	writeFileSync,
} from "node:fs";
import { basename, dirname, join } from "node:path";
import { buildDesktop } from "./build-desktop.mjs";

function stagePrograms(stage) {
	const live = join(process.env.LEAF_LIVE_DIR ?? "out/mac/live", "live2/build");
	const lib = join(stage, "lib");
	mkdirSync(lib, { recursive: true });
	const files = new Set([
		join(live, "texpresso"),
		join(live, "texpresso-xetex"),
		...["tectonic", "mutool", "xz", "fc-list"].map((name) =>
			execFileSync("which", [name], { encoding: "utf8" }).trim(),
		),
	]);
	// Ship only the non-system libraries loaded by these programs.
	for (const file of files) {
		const name = basename(file);
		const target = join(
			name.endsWith(".dylib") ? lib : join(stage, "bin"),
			name,
		);
		if (existsSync(target)) continue;
		copyFileSync(file, target);
		const imports = execFileSync("otool", ["-L", file], { encoding: "utf8" });
		const dependencies = Array.from(
			imports.matchAll(/^\s+(.+?) \(compatibility version/gm),
		);
		// The first entry in a dylib is its own install name.
		const dylib = name.endsWith(".dylib");
		const edits = [];
		if (dylib) {
			dependencies.shift();
			edits.push("-id", `@loader_path/${name}`);
		}
		for (const [, path] of dependencies) {
			if (path.startsWith("/usr/lib/") || path.startsWith("/System/")) continue;
			const dir = dylib ? "@loader_path" : "@loader_path/../lib";
			edits.push("-change", path, `${dir}/${basename(path)}`);
			const local =
				process.env.LEAF_PREFIX &&
				join(process.env.LEAF_PREFIX, "lib", basename(path));
			files.add(
				local && existsSync(local)
					? local
					: path.replace(/^@loader_path/, dirname(file)),
			);
		}
		if (edits.length) {
			chmodSync(target, 0o755);
			execFileSync("install_name_tool", [...edits, target]);
			// Apple Silicon requires a valid local code hash after changing Mach-O load commands.
			execFileSync("codesign", ["--force", "--sign", "-", target]);
		}
		// SDL2 compatibility loads SDL3 at runtime.
		if (name === "libSDL2-2.0.0.dylib")
			files.add("/opt/homebrew/lib/libSDL3.dylib");
	}
	writeFileSync(
		join(lib, "fonts.conf"),
		`<fontconfig>
	<dir>/System/Library/Fonts</dir>
	<dir>/Library/Fonts</dir>
	<dir>~/Library/Fonts</dir>
	<dir>/System/Library/AssetsV2/com_apple_MobileAsset_Font7</dir>
	<cachedir prefix="xdg">fontconfig</cachedir>
</fontconfig>`,
	);
}
buildDesktop(stagePrograms);
