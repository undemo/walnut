import { randomUUID } from "node:crypto";
import {
	linkSync,
	lstatSync,
	mkdirSync,
	realpathSync,
	renameSync,
	rmdirSync,
	unlinkSync,
} from "node:fs";
import { readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ignoreUpdate, type NativeFileWrite } from "@leaf/native";
import {
	type FilePath,
	type HistoryEntry,
	historyPath,
	LeafError,
} from "@leaf/protocol";
import { fingerprint } from "./files.ts";

type Write = NativeFileWrite & { to?: FilePath };
export interface Batch {
	writes: Write[];
	folders?: {
		create: { from?: FilePath; to: FilePath }[];
		remove: Map<FilePath, bigint>;
	};
	revision: number;
	before: HistoryEntry["id"] | null;
}

export function target(root: string, path: string) {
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

export function vacant(root: string, path: string) {
	const full = target(root, path);
	if (lstatSync(full, { throwIfNoEntry: false }))
		throw new LeafError("file_exists", "目标名称已存在");
	return full;
}

function verify(root: string, w: Write) {
	if (w.to) vacant(root, w.to);
	if (expected(root, w.path) !== w.expected)
		throw new LeafError("version_conflict", "文件已更新，请重新查看差异");
}

async function stage(root: string, w: Write, temps: Map<string, string>) {
	verify(root, w);
	if (!w.bytes) return;
	let dir = dirname(target(root, w.path));
	while (!lstatSync(dir, { throwIfNoEntry: false })) dir = dirname(dir);
	const temp = join(dir, `.leaf-${randomUUID()}`);
	temps.set(w.path, temp);
	await writeFile(temp, w.bytes, {
		flag: "wx",
		mode: w.executable ? 0o755 : 0o644,
	});
}

function createFolders(root: string, folders: NonNullable<Batch["folders"]>) {
	for (const [path, time] of folders.remove) {
		const st = lstatSync(target(root, path), {
			bigint: true,
			throwIfNoEntry: false,
		});
		if (!st?.isDirectory() || st.ctimeNs !== time)
			throw new LeafError("version_conflict", "目录已更新");
	}
	for (const { to } of folders.create) mkdirSync(vacant(root, to));
}
function commit(
	root: string,
	{ folders, writes }: Batch,
	temps: Map<string, string>,
	written: Write[],
) {
	for (const w of writes) verify(root, w);
	if (folders) createFolders(root, folders);
	for (const w of writes) {
		const full = target(root, w.path),
			temp = temps.get(w.path);
		if (temp) {
			mkdirSync(dirname(full), { recursive: true });
			if (w.expected) renameSync(temp, full);
			else {
				linkSync(temp, full);
				unlinkSync(temp);
			}
			temps.delete(w.path);
		} else {
			if (w.to) {
				const dest = vacant(root, w.to);
				if (w.to.startsWith(".leaf/zh/"))
					mkdirSync(dirname(dest), { recursive: true });
				linkSync(full, dest);
			}
			unlinkSync(full);
		}
		written.push(w);
	}
	if (folders)
		for (const path of folders.remove.keys()) rmdirSync(target(root, path));
}

/** Publish only after preparing every replacement and revalidating all inputs. */
export async function publish(
	root: string,
	batch: Batch,
	revision: () => number,
	finish: (writes: Write[]) => void,
) {
	const temps = new Map<string, string>();
	const written: Write[] = [];
	try {
		for (const w of batch.writes) await stage(root, w, temps);
		if (revision() !== batch.revision)
			throw new LeafError("version_conflict", "内容已更新，请重试");
		commit(root, batch, temps, written);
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
