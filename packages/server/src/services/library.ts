import { hash, randomUUID } from "node:crypto";
import {
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { listModels } from "@leaf/agent";
import { NativeHistory } from "@leaf/native";
import {
	type LabelChange,
	LeafError,
	type LibraryLabel,
	type LibraryProject,
	libraryLabel,
	type ProjectId,
	projectId,
	projectTags,
	projectTemplate,
	tagColor,
} from "@leaf/protocol";
import writeAtomic from "write-file-atomic";
import { z } from "zod";
import { ignoreRules } from "../workspace/batch.ts";
import { inventory } from "../workspace/files.ts";
import { projectRoot, validName, windows } from "../workspace/paths.ts";
import type { Catalog } from "./agent.ts";
import { importArchive } from "./archive.ts";
import { loadTable, shadow } from "./bilingual/storage.ts";
import { Covers } from "./covers.ts";
import type { PreviewService } from "./preview.ts";
import type { TexPackage } from "./tex/catalog.ts";
import { download } from "./tex/resolve.ts";
import type { TexService } from "./tex/service.ts";

const metadata = z.object({
	tags: projectTags,
	template: projectTemplate.optional(),
});
function info(path: string) {
	return lstatSync(path, { throwIfNoEntry: false });
}
function paired(root: string, files: ReturnType<typeof inventory>["files"]) {
	try {
		const table = loadTable(root);
		return (
			!!table &&
			[...files.keys()].some(
				(path) => table.files[path] && files.has(shadow(path)),
			)
		);
	} catch {
		return false;
	}
}

/** Only a direct, non-symlink child with a regular entry point may be registered. */
function eligible(dir: string) {
	return (
		info(dir)?.isDirectory() &&
		info(join(dir, "main.tex"))?.isFile() &&
		(!windows || readdirSync(dir).includes("main.tex")) &&
		!info(join(dir, ".leaf"))?.isSymbolicLink() &&
		!info(join(dir, ".git"))?.isSymbolicLink()
	);
}
function identify(name: string) {
	return projectId.parse(hash("sha256", name).slice(0, 32));
}

/** Library metadata and generated covers live outside all manuscript histories. */
export class Library {
	private readonly remove: (path: string) => Promise<void>;
	private readonly deleting = new Set<ProjectId>();
	private readonly tex: TexService;
	private readonly drafts = new Map<
		string,
		{ dir: string; root: string; packages: TexPackage[]; timer: NodeJS.Timeout }
	>();
	private readonly names = new Map<ProjectId, string>();
	private readonly root: string;
	readonly covers: Covers;
	private readonly move: (
		from: string,
		to: string | undefined,
		commit: () => void | Promise<void>,
	) => Promise<void>;
	private readonly catalog: Catalog;
	async models() {
		return { models: await listModels(this.catalog) };
	}
	constructor(
		root: string,
		preview: (path: string) => PreviewService | undefined,
		move: Library["move"],
		models: Catalog,
		tex: TexService,
		remove: (path: string) => Promise<void>,
	) {
		this.tex = tex;
		this.remove = remove;
		this.move = move;
		this.catalog = models;
		this.root = projectRoot(root);
		mkdirSync(join(this.root, ".walnut"), { recursive: true });
		this.discover();
		this.covers = new Covers(
			(id) => this.path(id),
			(id) => this.dataPath(id, "cover"),
			preview,
			tex,
		);
	}
	projects() {
		this.discover();
		return Array.from(this.names, ([id, name]) => ({
			path: this.path(id),
			name,
		}));
	}
	private discover() {
		this.names.clear();
		for (const item of readdirSync(this.root, { withFileTypes: true })) {
			if (
				item.name.startsWith(".") ||
				!validName(item.name) ||
				!item.isDirectory() ||
				this.deleting.has(identify(item.name)) ||
				!eligible(join(this.root, item.name))
			)
				continue;
			this.names.set(identify(item.name), item.name);
		}
	}
	path(id: ProjectId) {
		if (this.deleting.has(id))
			throw new LeafError("version_conflict", "项目正在删除");
		const name = this.names.get(id);
		if (
			name &&
			(!windows || readdirSync(this.root).includes(name)) &&
			eligible(join(this.root, name))
		)
			return join(this.root, name);
		throw new LeafError("file_unavailable", "找不到项目，请刷新项目库");
	}
	private dataPath(id: ProjectId | "labels", kind = "json") {
		const dir = join(this.root, ".walnut"),
			file = join(dir, `${id}.${kind}`);
		if (!info(dir)?.isDirectory() || info(file)?.isSymbolicLink())
			throw new LeafError("file_unavailable", "项目库配置路径不可用");
		return file;
	}
	private meta(id: ProjectId) {
		const file = this.dataPath(id);
		return info(file)
			? metadata.parse(JSON.parse(readFileSync(file, "utf8")))
			: { tags: [] };
	}
	private describe(id: ProjectId, name: string): LibraryProject {
		const path = this.path(id);
		const { files, modified } = inventory(path, new Set());
		return {
			id,
			name,
			modified,
			bilingual: paired(path, files),
			...this.meta(id),
		};
	}
	list() {
		this.discover();
		return Array.from(this.names, ([id, name]) => this.describe(id, name)).sort(
			(a, b) => b.modified - a.modified,
		);
	}
	private readLabels(legacy?: Partial<Record<string, string | undefined>>) {
		const file = this.dataPath("labels");
		if (info(file))
			return libraryLabel.array().parse(JSON.parse(readFileSync(file, "utf8")));
		const defaults = [
			"截稿冲刺",
			"审稿返修",
			"待整理",
			"学位论文",
			"会议论文",
			"期刊模板",
		];
		const used = new Set<string>();
		return tagColor.options.map((color, i) => {
			const base = legacy?.[color] ?? defaults[i] ?? color;
			let name = base;
			for (let n = 2; used.has(name.toLowerCase()); n++)
				name = `${base.slice(0, 20)} ${n}`;
			used.add(name.toLowerCase());
			return { id: color, name, color };
		});
	}
	labels(change: LabelChange) {
		const file = this.dataPath("labels");
		const labels: LibraryLabel[] = this.readLabels(
			change.kind === "init" ? change.legacy : undefined,
		);
		if (change.kind === "init" && info(file)) return labels;
		if (change.kind !== "init") {
			const index = labels.findIndex((l) => l.id === change.id);
			if (change.id && index === -1)
				throw new LeafError("invalid_params", "标签已删除，请刷新");
			if (change.kind === "delete") {
				labels.splice(index, 1);
				this.discover();
				for (const id of this.names.keys()) {
					const { tags } = this.meta(id);
					if (tags.includes(change.id))
						this.tags(
							id,
							tags.filter((t) => t !== change.id),
						);
				}
			} else {
				const { id = randomUUID(), name, color } = change;
				if (
					labels.some(
						(l) => l.id !== id && l.name.toLowerCase() === name.toLowerCase(),
					)
				)
					throw new LeafError("invalid_params", "标签名已存在");
				labels[index === -1 ? labels.length : index] = { id, name, color };
			}
		}
		writeAtomic.sync(file, JSON.stringify(labels));
		return labels;
	}
	tags(id: ProjectId, tags: string[]) {
		this.path(id);
		const known = new Set(this.readLabels().map((l) => l.id));
		if (tags.some((t) => !known.has(t)))
			throw new LeafError("invalid_params", "标签已删除，请刷新");
		writeAtomic.sync(
			this.dataPath(id),
			JSON.stringify({ ...this.meta(id), tags }),
		);
		return tags;
	}
	async delete(id: ProjectId) {
		const source = this.path(id);
		await this.move(source, undefined, async () => {
			this.path(id);
			this.deleting.add(id);
			try {
				await this.remove(source);
				this.names.delete(id);
				this.tex.reset(source);
				for (const kind of ["json", "cover"])
					rmSync(this.dataPath(id, kind), { force: true });
			} finally {
				this.deleting.delete(id);
			}
		});
	}
	async rename(id: ProjectId, name: string) {
		const source = this.path(id),
			dest = join(this.root, name),
			next = identify(name);
		if (id === next) return this.describe(id, name);
		if (info(dest)) throw new LeafError("file_exists", "项目名称已存在");
		await this.move(source, dest, () => {
			this.path(id);
			const moves = [[source, dest] as const];
			for (const kind of ["json", "cover"]) {
				const old = this.dataPath(id, kind);
				if (info(old)) moves.push([old, this.dataPath(next, kind)]);
			}
			// Recheck after flushing the old instance and before the first rename.
			if (moves.some(([, to]) => info(to)))
				throw new LeafError("file_exists", "项目名称已存在");
			let done = 0;
			try {
				for (const [from, to] of moves) {
					renameSync(from, to);
					done++;
				}
			} catch (error) {
				for (const [from, to] of moves.slice(0, done).reverse())
					renameSync(to, from);
				if ((error as NodeJS.ErrnoException).code === "EBUSY")
					throw new LeafError(
						"file_unavailable",
						"独立挂载的文件夹不能直接改名",
					);
				throw error;
			}
			this.names.delete(id);
			this.names.set(next, name);
			this.tex.rename(source, dest);
		});
		return this.describe(next, name);
	}
	async create(name: string) {
		const dir = mkdtempSync(join(this.root, ".blank-"));
		try {
			writeFileSync(
				join(dir, "main.tex"),
				"\\documentclass{article}\n\\begin{document}\n\n\\null\n\n\\end{document}\n",
			);
			return await this.publish(name, dir, "blank");
		} finally {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	async importZip(
		name: string | null,
		bytes: Buffer,
		entry: string | null,
		signal: AbortSignal,
	) {
		const dir = mkdtempSync(join(this.root, ".import-"));
		let keep = false;
		try {
			const result = await importArchive(bytes, dir, entry, signal);
			if ("entries" in result) return result;
			const packages = await this.tex.inspect(result.root);
			signal.throwIfAborted();
			const id = randomUUID();
			const timer = setTimeout(() => this.discard(id), 30 * 60_000).unref();
			this.drafts.set(id, { dir, root: result.root, packages, timer });
			keep = true;
			if (name) return this.createZip(name, id);
			return {
				id,
				items: packages
					.filter((p) => !this.tex.store.has(p.name))
					.map(download),
			};
		} finally {
			if (!keep) rmSync(dir, { recursive: true, force: true });
		}
	}
	async createZip(name: string, id: string) {
		const draft = this.drafts.get(id);
		if (!draft)
			throw new LeafError("file_unavailable", "模板已过期，请重新选择");
		try {
			const project = await this.publish(name, draft.root, "zip");
			this.tex.prefetch(this.path(project.id), draft.packages);
			return project;
		} finally {
			this.discard(id);
		}
	}
	discard(id: string) {
		const draft = this.drafts.get(id);
		if (!draft) return;
		clearTimeout(draft.timer);
		this.drafts.delete(id);
		rmSync(draft.dir, { recursive: true, force: true });
	}
	close() {
		for (const id of this.drafts.keys()) this.discard(id);
		return this.covers.close();
	}
	private async publish(
		name: string,
		source: string,
		template: "blank" | "zip",
	) {
		const path = join(this.root, name),
			id = identify(name);
		if (info(path)) throw new LeafError("file_exists", "项目名称已存在");
		await NativeHistory.open(source, true);
		const rules = await ignoreRules(source);
		if (rules) writeAtomic.sync(join(source, rules.path), rules.bytes);
		if (info(path)) throw new LeafError("file_exists", "项目名称已存在");
		renameSync(source, path);
		try {
			writeAtomic.sync(
				this.dataPath(id),
				JSON.stringify({ tags: [], template }),
			);
		} catch (error) {
			rmSync(path, { recursive: true, force: true });
			throw error;
		}
		this.names.set(id, name);
		this.tex.reset(path);
		return this.describe(id, name);
	}
}
