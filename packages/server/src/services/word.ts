import { readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Cancellation, exportWord } from "@leaf/native";
import { texPaths } from "../workspace/blocks.ts";
import { sourcePath } from "../workspace/files.ts";
import type { Inputs } from "./inputs.ts";
import { plan } from "./tex/resolve.ts";
import type { TexService } from "./tex/service.ts";

/** Other desktop sessions may still be rendering in the same temp directory. */
export async function cleanWordTemps() {
	const root = tmpdir();
	for (const dir of await readdir(root, { withFileTypes: true })) {
		const match = /^walnut-tex2word-(\d+)-[\w-]+$/.exec(dir.name);
		if (!dir.isDirectory() || !match) continue;
		const pid = Number(match[1]);
		if (pid !== process.pid) {
			try {
				process.kill(pid, 0);
				continue;
			} catch (err) {
				if ((err as NodeJS.ErrnoException).code !== "ESRCH") continue;
			}
		}
		await rm(join(root, dir.name), { recursive: true, force: true });
	}
}

const drawing =
	/\\begin\s*\{(?:picture|tikzpicture|pgfpicture|circuitikz|tikzcd|forest|pspicture)\}/;
const packages = [
	"standalone",
	"pgf",
	"xcolor",
	"graphics",
	"tools",
	"etoolbox",
	"amsmath",
	"infwarerr",
	"ltxcmds",
];

async function preparePictures(
	input: Inputs,
	tex: TexService,
	signal: AbortSignal,
) {
	if (packages.every((name) => tex.store.has(name))) return;
	for (const file of texPaths(input)) {
		const source = await readFile(sourcePath(input.root, file), {
			encoding: "utf8",
			signal,
		});
		if (!drawing.test(source)) continue;
		const missing = plan(await tex.store.catalog(), packages).filter(
			(p) => !tex.store.has(p.name),
		);
		await tex.fetch(missing, undefined, signal);
		return;
	}
}

export async function wordDocument(
	input: Inputs,
	tex: TexService,
	signal: AbortSignal,
) {
	input.flush();
	try {
		await preparePictures(input, tex, signal);
	} catch (err) {
		if (!signal.aborted) tex.log.warn({ err }, "word.pictures");
	}
	signal.throwIfAborted();
	const cancel = new Cancellation();
	const stop = () => cancel.cancel();
	signal.addEventListener("abort", stop);
	try {
		return await exportWord(input.root, cancel);
	} finally {
		signal.removeEventListener("abort", stop);
	}
}
