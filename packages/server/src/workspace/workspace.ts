import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { ProjectWatcher } from "@leaf/native";
import {
	type Anchor,
	type DocUpdates,
	documentPath,
	type FilePath,
	filePath,
	LeafError,
	type Params,
	type Payload,
	sourceLocation,
	update,
} from "@leaf/protocol";
import writeAtomic from "write-file-atomic";
import { type Batch, expected, publish } from "./batch.ts";
import { Blocks } from "./blocks.ts";
import {
	advance,
	type Document,
	difference,
	diskText,
	openDocument,
	publishedChanges,
} from "./document.ts";
import { editable, inventory, sourcePath } from "./files.ts";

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
	batch: ["history" | "translator" | "user"];
}> {
	readonly root: string;
	readonly mainFile = filePath.parse("main.tex");
	revision = 0;
	private docs = new Map<FilePath, Document>();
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
	constructor(root: string, watcher = new ProjectWatcher(root)) {
		super();
		this.root = realpathSync(root);
		this.on("change", () => this.revision++);
		this.on("files", () => this.revision++);
		this.snapshot = inventory(this.root);
		sourcePath(this.root, this.mainFile);
		let last = Date.now();
		this.interval = setInterval(() => {
			try {
				const notified = watcher.changed();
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
	list(shadows = false) {
		return [...this.snapshot.keys()]
			.filter((p) => shadows || !p.startsWith("."))
			.sort()
			.map((path) => ({ path, editable: editable(path) }));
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
		origin: "history" | "translator" | "agent",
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
					this.published(writes, origin === "agent");
					if (writes.length)
						this.emit("batch", origin === "history" ? "history" : "translator");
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
	private published(writes: Batch["writes"], paired: boolean) {
		const pending: DocUpdates[] = [];
		for (const w of writes) {
			const path = documentPath.safeParse(w.path);
			if (!path.success || !w.bytes) continue;
			const doc = this.docs.get(path.data);
			if (!doc) continue;
			clearTimeout(this.timers.get(path.data));
			this.timers.delete(path.data);
			const event = publishedChanges(doc, path.data, w.bytes, paired);
			if (event) pending.push(event);
		}
		for (const event of pending) this.emit("change", event, paired);
		this.scan("history");
		this.blockIndex?.restore(writes);
	}
	private schedule(path: FilePath) {
		clearTimeout(this.timers.get(path));
		this.timers.set(
			path,
			setTimeout(() => {
				try {
					this.save(path);
				} catch (error) {
					this.emit("fault", error);
				}
			}, 120),
		);
	}
	private reconcile(path: FilePath, doc: Document, disk: string) {
		const decoded = diskText(disk);
		doc.newline = decoded.newline;
		disk = decoded.text;
		if (disk === doc.disk) return;
		const edits = difference(doc.disk, disk).map(
			difference(doc.disk, doc.text.toString()),
		);
		doc.disk = disk;
		this.apply("external", {
			path,
			version: doc.version,
			updates: [
				update.parse({
					clientID: `external-${randomUUID()}`,
					changes: edits.toJSON(),
				}),
			],
		});
	}
	/** Persist one open document immediately, reconciling external edits first. */
	save(path: FilePath) {
		clearTimeout(this.timers.get(path));
		this.timers.delete(path);
		const doc = this.docs.get(path);
		if (!doc) throw new LeafError("file_unavailable", "该文件尚未打开或已移除");
		const full = sourcePath(this.root, path);
		try {
			this.reconcile(path, doc, readFileSync(full, "utf8"));
			const text = doc.text.toString();
			if (doc.disk !== text) {
				writeAtomic.sync(full, text.replaceAll("\n", doc.newline));
				doc.disk = text;
			}
		} catch (error) {
			if (
				!(error instanceof Error) ||
				!("code" in error) ||
				error instanceof LeafError
			)
				throw error;
			const reason =
				error.code === "ENOSPC"
					? "磁盘空间不足"
					: error.code === "EACCES" || error.code === "EPERM"
						? "没有写入权限"
						: error.code === "EROFS"
							? "文件系统只读"
							: String(error.code);
			throw new LeafError("file_unavailable", reason);
		}
		this.emit("saved", path);
		return {};
	}
	flush() {
		for (const path of [...this.timers.keys()]) this.save(path);
	}
	scan(source: "notify" | "poll" | "history") {
		const next = inventory(this.root);
		const added = [...next.keys()].filter((p) => !this.snapshot.has(p));
		const removed = [...this.snapshot.keys()].filter((p) => !next.has(p));
		const modified = [...next.keys()].filter(
			(p) => this.snapshot.has(p) && this.snapshot.get(p) !== next.get(p),
		);
		this.snapshot = next;
		for (const path of removed) {
			clearTimeout(this.timers.get(path));
			this.timers.delete(path);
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
		if (added.length || removed.length || external.length)
			this.emit("files", { added, removed, modified: external }, source);
	}
	close() {
		clearInterval(this.interval);
		this.flush();
		return this.blockIndex?.close();
	}
}
