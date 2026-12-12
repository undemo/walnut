import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, renameSync, unlinkSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ignoreUpdate, type NativeFileWrite } from "@leaf/native";
import { type HistoryEntry, historyPath, LeafError } from "@leaf/protocol";
import { fingerprint } from "./files.ts";

export interface Batch {
	writes: NativeFileWrite[];
	revision: number;
	before: HistoryEntry["id"] | null;
}

function target(root: string, path: string) {
	historyPath.parse(path);
	let dir = root;
	for (const part of path.split("/").slice(0, -1)) {
		dir = join(dir, part);
		const info = lstatSync(dir, { throwIfNoEntry: false });
		if (
			info &&
			(!info.isDirectory() ||
				realpathSync(dir) !== dir ||
				lstatSync(join(dir, ".git"), { throwIfNoEntry: false }))
		)
			throw new LeafError("path_outside_project", "文件不在当前项目");
	}
	return join(root, path);
}

export function expected(root: string, path: string) {
	const stat = lstatSync(target(root, path), {
		bigint: true,
		throwIfNoEntry: false,
	});
	if (stat && !stat.isFile())
		throw new LeafError("file_unavailable", "文件不可用");
	return stat && `${fingerprint(stat)}/${stat.ctimeNs}`;
}

function verify(root: string, w: NativeFileWrite) {
	if (expected(root, w.path) !== w.expected)
		throw new LeafError("version_conflict", "文件已更新，请重新查看差异");
}

async function stage(
	root: string,
	w: NativeFileWrite,
	temps: Map<string, string>,
) {
	verify(root, w);
	if (!w.bytes) return;
	const dir = dirname(target(root, w.path));
	await mkdir(dir, { recursive: true });
	const temp = join(dir, `.leaf-${randomUUID()}`);
	temps.set(w.path, temp);
	await writeFile(temp, w.bytes, {
		flag: "wx",
		mode: w.executable ? 0o755 : 0o644,
	});
}

/** Publish only after preparing every replacement and revalidating all inputs. */
export async function publish(
	root: string,
	batch: Batch,
	revision: () => number,
	finish: (writes: NativeFileWrite[]) => void,
) {
	const temps = new Map<string, string>();
	const written: NativeFileWrite[] = [];
	try {
		for (const w of batch.writes) await stage(root, w, temps);
		if (revision() !== batch.revision)
			throw new LeafError("version_conflict", "内容已更新，请重试");
		for (const w of batch.writes) verify(root, w);
		for (const w of batch.writes) {
			const full = target(root, w.path),
				temp = temps.get(w.path);
			if (temp) {
				renameSync(temp, full);
				temps.delete(w.path);
			} else unlinkSync(full);
			written.push(w);
		}
	} catch (error) {
		if (!written.length && error instanceof LeafError) throw error;
		throw new LeafError(
			"history_incomplete",
			`写入中断，已写入 ${written.length} 个文件`,
			{ before: batch.before, written: written.map((w) => w.path) },
		);
	} finally {
		finish(written);
		if (temps.size)
			await Promise.all([...temps.values()].map((p) => rm(p, { force: true })));
	}
}

export async function ignoreRules(root: string) {
	const path = ".gitignore",
		stamp = expected(root, path);
	const old = stamp ? await readFile(join(root, path), "utf8") : "";
	const next = ignoreUpdate(old);
	return next
		? {
				path,
				bytes: Buffer.from(next),
				executable: false,
				...(stamp ? { expected: stamp } : {}),
			}
		: undefined;
}
