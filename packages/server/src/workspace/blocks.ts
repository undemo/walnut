import { ChangeSet } from "@codemirror/state";
import { NativeBlocks } from "@leaf/native";
import { type FilePath, LeafError, type Update } from "@leaf/protocol";
import type { Workspace } from "./workspace.ts";

function isTex(path: string) {
	return path.toLowerCase().endsWith(".tex");
}
export function texPaths(workspace: Pick<Workspace, "list">) {
	return workspace
		.list()
		.map((f) => f.path)
		.filter(isTex);
}

type PendingSource = { text: string; updates?: Update[] };
function splices(updates: Update[]) {
	const change = updates
		.map((u) => ChangeSet.fromJSON(u.changes))
		.reduce((a, b) => a.compose(b));
	const edits: { from: number; to: number; insert: string }[] = [];
	change.iterChanges((from, to, _fromB, _toB, insert) =>
		edits.push({ from, to, insert: insert.toString() }),
	);
	return edits;
}

/** Serialize native tree edits and persist identities only after the matching source write. */
export class Blocks {
	private readonly ws: Workspace;
	private readonly index: ReturnType<typeof NativeBlocks.open>;
	private tail: Promise<void> | undefined;
	private queue: Parameters<InstanceType<typeof NativeBlocks>["update"]>[] = [];
	private versions = new Map<FilePath, number>();
	private dirty = new Map<FilePath, PendingSource>();
	private removed = new Set<FilePath>();
	constructor(ws: Workspace) {
		this.ws = ws;
		const paths = texPaths(ws);
		this.index = NativeBlocks.open(ws.root, paths);
		for (const path of paths) this.touch(path);
		this.flush(paths);
		ws.on("change", (e) => {
			if (isTex(e.path)) this.touch(e.path, e.updates);
		});
		ws.on("saved", (p) => {
			if (isTex(p)) this.flush([p]);
		});
		ws.on("files", (e) => {
			const paths = [...e.added, ...e.modified].filter((p) => isTex(p));
			for (const p of e.removed.filter((p) => isTex(p))) {
				this.versions.delete(p);
				this.dirty.delete(p);
				this.removed.add(p);
			}
			for (const p of paths) this.touch(p);
			if (this.removed.size || paths.length)
				this.flush(paths.filter((p) => ws.onDisk(p)));
		});
	}
	private touch(path: FilePath, updates?: Update[]) {
		const doc = this.ws.read(path);
		if (
			this.versions.get(path) === doc.version &&
			!this.removed.has(path) &&
			this.ws.isOpen(path)
		)
			return;
		this.versions.set(path, doc.version);
		const prev = this.dirty.get(path);
		const next: PendingSource = { text: doc.text };
		if (updates?.length && (!prev || prev.updates)) {
			next.updates = prev?.updates ?? [];
			next.updates.push(...updates);
		}
		this.dirty.set(path, next);
	}
	private flush(save?: FilePath[]) {
		if (this.dirty.size || this.removed.size || save) {
			const sources = Array.from(this.dirty, ([path, s]) => ({
					path,
					text: s.text,
					...(s.updates ? { edits: splices(s.updates) } : {}),
				})),
				removed = [...this.removed];
			this.dirty.clear();
			this.removed.clear();
			this.queue.push([sources, removed, save]);
		}
		if (!this.tail && this.queue.length) {
			this.tail = this.drain().finally(() => {
				this.tail = undefined;
			});
			void this.tail.catch((e) => this.ws.emit("fault", e));
		}
	}
	private async drain() {
		const index = await this.index;
		for (let batch = this.queue[0]; batch; batch = this.queue[0]) {
			await index.update(...batch);
			this.queue.shift();
		}
	}
	async current() {
		this.flush();
		await this.tail;
		return await this.index;
	}
	has(path: FilePath) {
		return this.versions.has(path);
	}
	check(path: FilePath, version: number) {
		if (!this.has(path))
			throw new LeafError("file_unavailable", "文件未建立块索引");
		if (this.ws.version(path) !== version)
			throw new LeafError("version_conflict", "源码已更新");
	}
	async close() {
		this.flush();
		await this.tail;
	}
}
