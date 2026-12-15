import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ProjectWatcher } from "@leaf/native";
import {
	type Anchor,
	type DocUpdates,
	documentPath,
	type FileEntry,
	type FilePath,
	filePath,
	LeafError,
	type Params,
	type Payload,
	sourceLocation,
} from "@leaf/protocol";
import writeAtomic from "write-file-atomic";
import { type Batch, expected, publish } from "./batch.ts";
import { Blocks } from "./blocks.ts";
import {
	advance,
	type Document,
	diskText,
	externalUpdate,
	openDocument,
	publishedChanges,
} from "./document.ts";
import {
	editable,
	entry,
	inventory,
	saveFailure,
	sourcePath,
} from "./files.ts";
import { projectRoot, windows } from "./paths.ts";

const saveDelays = [120, 30, 100, 300];

type Metadata = {
	metadata: ".leaf/align.json" | ".leaf/glossary.toml";
	text: string;
};
const location = sourceLocation.extend({ path: documentPath }).nullable();
/** Serialize edits and disk reconciliation on the Node event loop. */
export class Workspace extends EventEmitter<{
	change: [DocUpdates, paired?: boolean];
	saved: [FilePath];
	files: [Payload<"fs.changed">, "notify" | "poll" | "history"];
	fault: [unknown];
	batch: ["history" | "translator" | "user", Batch["writes"]?];
}> {
	readonly root: string;
	readonly mainFile = filePath.parse("main.tex");
	revision = 0;
	private docs = new Map<FilePath, Document>();
	private dirs = new Set<FilePath>();
	private snapshot: Map<FilePath, string>;
	private timers = new Map<FilePath, ReturnType<typeof setTimeout>>();
	private interval: ReturnType<typeof setInterval>;
	private blockIndex: Blocks | undefined;
	get blocks() {
		this.blockIndex ??= new Blocks(this);
		return this.blockIndex;
	}
	isOpen(path: FilePath) {
		return this.docs.has(path);
	}
	version(path: FilePath) {
		return this.docs.get(path)?.version ?? this.open(path).version;
	}
	onDisk(path: FilePath) {
		const d = this.docs.get(path);
		return !d || d.text.toString() === d.disk;
	}
	read(path: FilePath) {
		const d = this.docs.get(path);
		return d
			? { text: d.text.toString(), version: d.version }
			: {
					text: diskText(readFileSync(sourcePath(this.root, path), "utf8"))
						.text,
					version: 0,
				};
	}
	async resolve(anchor: Anchor) {
		if (!this.blocks.has(anchor.path)) return { status: "lost" as const };
		const version = this.version(anchor.path),
			index = await this.blocks.current();
		const loc = location.parse(await index.resolve(anchor));
		if (!this.blocks.has(anchor.path)) return { status: "lost" as const };
		if (this.version(anchor.path) !== version)
			throw new LeafError("version_conflict", "源码已更新");
		return loc
			? { ...loc, version, status: "resolved" as const }
			: { status: "lost" as const };
	}
	constructor(root: string, watcher?: { changed(): boolean }) {
		super();
		this.root = projectRoot(root);
		this.on("change", () => this.revision++);
		this.on("files", () => this.revision++);
		this.snapshot = inventory(this.root, this.dirs).files;
		sourcePath(this.root, this.mainFile);
		try {
			watcher ??= new ProjectWatcher(this.root);
		} catch (error) {
			if (!windows) throw error;
			queueMicrotask(() => this.emit("fault", error));
		}
		let last = Date.now();
		this.interval = setInterval(() => {
			let notified = false;
			try {
				notified = watcher?.changed() ?? false;
			} catch (error) {
				this.emit("fault", error);
				if (!windows) return;
				watcher = undefined;
			}
			try {
				if (notified || Date.now() - last >= 1000) {
					last = Date.now();
					this.scan(notified ? "notify" : "poll");
				}
			} catch (error) {
				this.emit("fault", error);
			}
		}, 100);
	}
	historyInput() {
		this.scan("poll");
		const unsaved: Record<string, string> = {};
		for (const [p, d] of this.docs)
			if (!this.onDisk(p))
				unsaved[p] = d.text.toString().replaceAll("\n", d.newline);
		return { revision: this.revision, unsaved, blocks: this.blocks.freeze() };
	}
	tree(): FileEntry[] {
		return [
			...this.list(),
			...[...this.dirs]
				.sort()
				.map((path) => ({ path, directory: true as const, editable: false })),
		];
	}
	list(shadows = false) {
		return [...this.snapshot.keys()]
			.filter((p) => shadows || !p.startsWith("."))
			.sort()
			.map(entry);
	}
	open(path: FilePath) {
		const full = sourcePath(this.root, path);
		if (!editable(path))
			throw new LeafError("file_unavailable", "请选择文本文件");
		let doc = this.docs.get(path);
		if (!doc) {
			doc = openDocument(readFileSync(full, "utf8"));
			this.docs.set(path, doc);
		}
		return { text: doc.text.toString(), version: doc.version };
	}
	/** Batch callers await publication. Editor updates remain synchronous. */
	apply(origin: "translator" | "user", params: Metadata): void;
	apply(
		origin: "history" | "translator" | "agent" | "user",
		params: Batch,
	): Promise<void>;
	apply(
		origin: DocUpdates["origin"],
		params: Params<"doc.push">,
	): { accepted: boolean };
	apply(
		origin: DocUpdates["origin"],
		params: Params<"doc.push"> | Batch | Metadata,
	) {
		if ("metadata" in params) {
			expected(this.root, params.metadata);
			writeAtomic.sync(join(this.root, params.metadata), params.text);
			this.revision++;
			this.emit("batch", origin === "user" ? "user" : "translator");
			return;
		}
		if ("writes" in params)
			return publish(
				this.root,
				params,
				() => this.revision,
				(writes) => {
					this.published(writes, origin === "agent", params.folders);
					const source =
						origin === "history" || origin === "user" ? origin : "translator";
					if (writes.length || params.folders)
						this.emit("batch", source, writes);
				},
			);
		this.open(params.path);
		const doc = this.docs.get(params.path);
		if (!doc || params.version !== doc.version) return { accepted: false };
		advance(doc, params.updates);
		if (doc.text.toString() !== doc.disk) this.schedule(params.path);
		this.emit("change", { ...params, origin, version: doc.version });
		return { accepted: true };
	}
	private published(
		writes: Batch["writes"],
		paired: boolean,
		folders?: Batch["folders"],
	) {
		const pending: DocUpdates[] = [];
		for (const w of writes) {
			const path = documentPath.safeParse(w.path);
			if (!path.success || !w.bytes) continue;
			const doc = this.docs.get(path.data);
			if (!doc) continue;
			this.cancelSave(path.data);
			const event = publishedChanges(doc, path.data, w.bytes, paired);
			if (event) pending.push(event);
		}
		for (const event of pending) this.emit("change", event, paired);
		const moved = writes.flatMap((w) =>
			w.to ? [{ from: documentPath.parse(w.path), to: w.to }] : [],
		);
		for (const { from, to } of folders?.create ?? [])
			if (from) moved.push({ from, to });
		this.scan("history", moved);
		this.blockIndex?.restore(writes);
	}
	private schedule(path: FilePath, attempt = 0) {
		clearTimeout(this.timers.get(path));
		const timer = setTimeout(() => {
			this.timers.delete(path);
			try {
				this.persist(path);
			} catch (error) {
				const code = (error as NodeJS.ErrnoException).code;
				if (
					windows &&
					attempt + 1 < saveDelays.length &&
					(code === "EBUSY" || code === "EPERM" || code === "EACCES")
				)
					this.schedule(path, attempt + 1);
				else this.emit("fault", saveFailure(error));
			}
		}, saveDelays[attempt]);
		this.timers.set(path, timer);
	}
	private reconcile(path: FilePath, doc: Document, disk: string) {
		const change = externalUpdate(doc, disk);
		if (change)
			this.apply("external", { path, version: doc.version, updates: [change] });
	}
	/** Persist one open document immediately, reconciling external edits first. */
	save(path: FilePath) {
		try {
			this.persist(path);
		} catch (error) {
			throw saveFailure(error);
		}
		return {};
	}
	private cancelSave(path: FilePath) {
		clearTimeout(this.timers.get(path));
		this.timers.delete(path);
	}
	private persist(path: FilePath) {
		if (!windows) this.cancelSave(path);
		const doc = this.docs.get(path);
		if (!doc) throw new LeafError("file_unavailable", "该文件尚未打开或已移除");
		const full = sourcePath(this.root, path);
		this.reconcile(path, doc, readFileSync(full, "utf8"));
		const text = doc.text.toString();
		if (doc.disk !== text) {
			writeAtomic.sync(full, text.replaceAll("\n", doc.newline));
			doc.disk = text;
		}
		if (windows) this.cancelSave(path);
		this.emit("saved", path);
	}
	flush() {
		if (!windows) {
			for (const path of [...this.timers.keys()]) this.save(path);
			return;
		}
		const failures: string[] = [];
		for (const path of this.docs.keys()) {
			if (!this.timers.has(path) && this.onDisk(path)) continue;
			try {
				this.save(path);
			} catch (error) {
				failures.push(`${path} — ${(error as Error).message}`);
			}
		}
		if (failures.length)
			throw new LeafError(
				"file_unavailable",
				`${this.root} 保存失败\n${failures.join("\n")}`,
			);
	}
	scan(
		source: "notify" | "poll" | "history",
		moved: Payload<"fs.changed">["moved"] = [],
	) {
		const dirs = new Set<FilePath>();
		const next = inventory(this.root, dirs).files;
		if (windows) {
			for (const [path, stamp] of this.snapshot)
				if (!next.has(path) && !this.onDisk(path)) next.set(path, stamp);
		}
		const changed =
			this.dirs.size !== dirs.size || [...this.dirs].some((p) => !dirs.has(p));
		this.dirs = dirs;
		const added = [...next.keys()].filter((p) => !this.snapshot.has(p));
		const removed = [...this.snapshot.keys()].filter((p) => !next.has(p));
		const modified = [...next.keys()].filter(
			(p) => this.snapshot.has(p) && this.snapshot.get(p) !== next.get(p),
		);
		this.snapshot = next;
		for (const path of removed) {
			this.cancelSave(path);
			this.docs.delete(path);
		}
		const external = modified.filter((path) => {
			const doc = this.docs.get(path);
			if (!doc) return true;
			const disk = readFileSync(sourcePath(this.root, path), "utf8");
			if (diskText(disk).text === doc.disk) {
				doc.newline = diskText(disk).newline;
				return false;
			}
			this.reconcile(path, doc, disk);
			return true;
		});
		const delta = {
			added,
			removed,
			modified: external,
			...(moved.length ? { moved } : {}),
		};
		if (changed || added.length || removed.length || external.length)
			this.emit("files", delta, source);
	}
	close() {
		clearInterval(this.interval);
		this.flush();
		return this.blockIndex?.close();
	}
}
