import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rename, rm, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { entries } from "tar";
import { Mirrors, unpack } from "../packages/server/src/services/tex/mirror.ts";
import {
	buildSeed,
	seed,
	TexStore,
} from "../packages/server/src/services/tex/store.ts";
import tools from "./tex-tools.json" with { type: "json" };

// Only the build may install executables. Their digests are pinned in the repository.
async function buildTools(dir, mirrors, arch = process.arch) {
	const platform =
		{ win32: "windows", darwin: "universal-darwin" }[process.platform] ??
		{ arm64: "aarch64-linux", amd64: "x86_64-linux", x64: "x86_64-linux" }[
			arch
		];
	const bin = join(dir, "bin");
	if (existsSync(bin)) return;
	const temp = await mkdtemp(join(dir, ".tools-"));
	try {
		for (const pkg of tools.filter((p) => p.name.endsWith(`.${platform}`))) {
			const file = join(temp, `${pkg.name}.tar.xz`);
			await mirrors.archive(pkg, file);
			await unpack(file, async (stream) => {
				for await (const entry of entries(stream, { strict: true })) {
					const name = basename(entry.path);
					if (
						!entry.path.startsWith(`bin/${platform}/`) ||
						entry.type !== "File" ||
						!/^(?:kpsewhich|biber|xdvipdfmx)(?:\.exe)?$|\.dll$/i.test(name)
					)
						continue;
					await writeFile(join(temp, name), entry.body, {
						flag: "wx",
						mode: 0o755,
					});
				}
			});
			await rm(file);
		}
		const ext = platform === "windows" ? ".exe" : "";
		for (const name of ["kpsewhich", "biber", "xdvipdfmx"])
			if (!existsSync(join(temp, name + ext))) throw Error(`缺少 ${name}`);
		await rename(temp, bin);
	} finally {
		await rm(temp, { force: true, recursive: true });
	}
}

const build = process.argv[2] === "--seed";
const dest = build ? (process.argv[3] ?? seed) : seed;
const mirrors = new Mirrors();
await mkdir(dest, { recursive: true });
if (build || !existsSync(join(dest, "base.json")))
	await buildSeed(dest, mirrors);
await buildTools(dest, mirrors, build ? process.argv[4] : undefined);
if (!build) {
	const store = await TexStore.open();
	const packages = process.argv.slice(2);
	if (packages.length) await store.install(packages);
	console.log(store.view);
}
