import { ChangeSet } from "@codemirror/state";
import {
	NativeBlocks,
	type NativeCatalog,
	type NativeFileWrite,
} from "@leaf/native";
import {
	block,
	documentPath,
	type FilePath,
	LeafError,
	type Update,
} from "@leaf/protocol";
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

type PendingSource = {
	text: string;
	entries?: string;
	previous?: string;
	updates?: Update[];
};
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
	private queue: Array<
		(index: InstanceType<typeof NativeBlocks>) => Promise<void>
	> = [];
	private versions = new Map<FilePath, number>();
	private dirty = new Map<FilePath, PendingSource>();
	private removed = new Set<FilePath>();
	constructor(ws: Workspace) {
		this.ws = ws;
		const paths = ws
			.list(true)
			.map((f) => f.path)
			.filter(isTex);
		this.index = NativeBlocks.open(ws.root, paths);
		for (const path of paths) this.touch(path);
		this.flush(paths);
		ws.on("change", (e) => {
			if (isTex(e.path)) this.touch(e.path, e.updates);
		});
		ws.on("saved", (p) => {
			if (isTex(p)) this.flush([p]);
		});
		ws.on("files", (e, source) => {
			const paths = [...e.added, ...e.modified].filter((p) => isTex(p));
			for (const p of e.removed.filter((p) => isTex(p))) {
				this.versions.delete(p);
				this.dirty.delete(p);
				this.removed.add(p);
			}
			for (const p of paths) this.touch(p);
			for (const { from, to } of e.moved ?? []) {
				const next = this.dirty.get(to);
				if (next) next.previous = from;
			}
			if (source !== "history" && (this.removed.size || paths.length))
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
					...(s.previous ? { previous: s.previous } : {}),
					...(s.entries
						? { entries: s.entries }
						: s.updates
							? { edits: splices(s.updates) }
							: {}),
				})),
				removed = [...this.removed];
			this.dirty.clear();
			this.removed.clear();
			this.queue.push((index) => index.update(sources, removed, save));
		}
		this.start();
	}
	private start() {
		if (!this.tail && this.queue.length) {
			this.tail = this.drain().finally(() => {
				this.tail = undefined;
			});
			void this.tail.catch((e) => this.ws.emit("fault", e));
		}
		return this.tail;
	}
	private async drain() {
		const index = await this.index;
		for (let batch = this.queue[0]; batch; batch = this.queue[0]) {
			await batch(index);
			this.queue.shift();
		}
	}
	async freeze() {
		this.flush();
		let frozen: NativeCatalog | undefined;
		this.queue.push(async (index) => {
			frozen = await index.freeze();
		});
		await this.start();
		if (!frozen) throw new Error("未获取块清单");
		return frozen;
	}
	/** Commit the whole batch once, including identities from the target revision. */
	restore(writes: NativeFileWrite[]) {
		const save: FilePath[] = [];
		for (const w of writes) {
			if (!w.bytes || !isTex(w.path) || !documentPath.safeParse(w.path).success)
				continue;
			const path = documentPath.parse(w.path);
			save.push(path);
			if (w.entries)
				this.dirty.set(path, {
					text: this.ws.read(path).text,
					entries: w.entries,
				});
		}
		for (const [p, s] of this.dirty) if (s.previous) save.push(p);
		if (save.length || this.removed.size || this.dirty.size) this.flush(save);
	}
	async current() {
		this.flush();
		await this.tail;
		return await this.index;
	}
	has(path: FilePath) {
		return this.versions.has(path);
	}
	async list(path: FilePath, version: number) {
		this.check(path, version);
		const index = await this.current();
		const blocks = block.array().parse(await index.blocks(path));
		this.check(path, version);
		return { version, blocks };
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
