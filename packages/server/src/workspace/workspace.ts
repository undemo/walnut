import { randomUUID } from "node:crypto";
import { EventEmitter } from "node:events";
import { readFileSync, realpathSync } from "node:fs";
import { ProjectWatcher } from "@leaf/native";
import {
	type Anchor,
	type DocUpdates,
	type FilePath,
	filePath,
	LeafError,
	type Params,
	type Payload,
	sourceLocation,
	update,
} from "@leaf/protocol";
import writeAtomic from "write-file-atomic";
import { Blocks } from "./blocks.ts";
import {
	advance,
	type Document,
	difference,
	diskText,
	openDocument,
} from "./document.ts";
import { editable, inventory, sourcePath } from "./files.ts";

/** Serialize edits and disk reconciliation on the Node event loop. */
export class Workspace extends EventEmitter<{
	change: [DocUpdates];
	saved: [FilePath];
	files: [Payload<"fs.changed">, "notify" | "poll"];
	fault: [unknown];
}> {
	readonly root: string;
	readonly mainFile = filePath.parse("main.tex");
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
		const loc = sourceLocation.nullable().parse(await index.resolve(anchor));
		if (!this.blocks.has(anchor.path)) return { status: "lost" as const };
		if (this.version(anchor.path) !== version)
			throw new LeafError("version_conflict", "源码已更新");
		return loc
			? { ...loc, version, status: "resolved" as const }
			: { status: "lost" as const };
	}
	private docs = new Map<FilePath, Document>();
	private snapshot: Map<FilePath, string>;
	private timers = new Map<FilePath, ReturnType<typeof setTimeout>>();
	private interval: ReturnType<typeof setInterval>;
	constructor(root: string, watcher = new ProjectWatcher(root)) {
		super();
		this.root = realpathSync(root);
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
	list() {
		return [...this.snapshot.keys()]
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
	apply(origin: DocUpdates["origin"], params: Params<"doc.push">) {
		this.open(params.path);
		const doc = this.docs.get(params.path);
		if (!doc || params.version !== doc.version) return { accepted: false };
		advance(doc, params.updates);
		if (doc.text.toString() !== doc.disk) this.schedule(params.path);
		this.emit("change", { ...params, origin, version: doc.version });
		return { accepted: true };
	}
	private schedule(path: FilePath) {
		clearTimeout(this.timers.get(path));
		this.timers.set(
			path,
			setTimeout(() => {
				try {
					this.persist(path);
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
	private persist(path: FilePath) {
		clearTimeout(this.timers.get(path));
		this.timers.delete(path);
		const doc = this.docs.get(path);
		if (!doc) return;
		const full = sourcePath(this.root, path);
		this.reconcile(path, doc, readFileSync(full, "utf8"));
		const text = doc.text.toString();
		if (doc.disk !== text) {
			writeAtomic.sync(full, text.replaceAll("\n", doc.newline));
			doc.disk = text;
		}
		this.emit("saved", path);
	}
	flush() {
		for (const path of [...this.timers.keys()]) this.persist(path);
	}
	private scan(source: "notify" | "poll") {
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
