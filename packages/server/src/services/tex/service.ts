import { hash } from "node:crypto";
import { existsSync, readFileSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	LeafError,
	type TexCategory,
	type TexProgress,
	type TexRemoval,
	type TexState,
} from "@leaf/protocol";
import type { Logger } from "pino";
import writeAtomic from "write-file-atomic";
import { basePackages, describe, type TexPackage } from "./catalog.ts";
import { type FontChoice, fontFiles } from "./fonts.ts";
import { IntegrityError } from "./mirror.ts";
import { TexProject } from "./project.ts";
import { download, large, scanTemplate, total } from "./resolve.ts";
import type { TexStore } from "./store.ts";

export type Usage = { used: string[]; fonts: FontChoice[] };
export type Entry = { path: string; name: string };

/** One store per server. Only open projects receive download or restart events. */
export class TexService {
	readonly store: TexStore;
	readonly log: Logger;
	private readonly projects: () => Entry[];
	private readonly active = new Map<string, TexProject>();
	private readonly transfers = new Map<string, TexProgress>();
	private readonly templates = new Map<string, TexProgress[]>();
	private readonly controller = new AbortController();
	private nextRefresh = 0;
	constructor(store: TexStore, projects: () => Entry[], log: Logger) {
		this.store = store;
		this.projects = projects;
		this.log = log;
	}
	private file(path: string) {
		return join(this.store.root, `${hash("sha256", path)}.json`);
	}
	usage(path: string): Usage {
		const file = this.file(path);
		return existsSync(file)
			? JSON.parse(readFileSync(file, "utf8"))
			: { used: [], fonts: [] };
	}
	record(path: string, inputs: string[], usage = this.usage(path)) {
		const used = new Set(inputs.map((file) => this.store.owner(file)?.name));
		const names = this.store.installed
			.filter((p) => used.has(p.name))
			.map((p) => p.name);
		if (names.join() === usage.used.join()) return;
		usage.used = names;
		this.save(path, usage);
	}
	save(path: string, usage: Usage) {
		writeAtomic.sync(this.file(path), JSON.stringify(usage));
	}
	rename(from: string, to: string) {
		const source = this.file(from);
		if (existsSync(source)) renameSync(source, this.file(to));
	}
	reset(path: string) {
		rmSync(this.file(path), { force: true });
	}
	fonts(path: string) {
		return fontFiles(this.usage(path).fonts);
	}
	open(path: string, notify: (state: TexState) => void, restart: () => void) {
		const project = new TexProject(this, path, notify, restart);
		this.active.set(path, project);
		return project;
	}
	release(path: string) {
		this.active.delete(path);
	}
	close() {
		this.controller.abort();
		this.active.clear();
	}
	catalog() {
		if (Date.now() >= this.nextRefresh) {
			this.nextRefresh = Date.now() + 86400000;
			void this.store
				.refresh(this.controller.signal)
				.catch((err) => this.log.warn({ err }, "tex.refresh"));
		}
		return this.store.catalog();
	}
	async list(category?: TexCategory) {
		if (!category)
			return this.store.installed.map(
				({ name, category, description, english, bytes }) => ({
					name,
					category,
					description: describe(name, english ?? description),
					bytes,
					installed: true,
				}),
			);
		const catalog = await this.catalog();
		return [...catalog.packages.values()]
			.filter((p) => p.category === category && !basePackages.includes(p.name))
			.map((p) => ({
				...download(p),
				category,
				description: p.description,
				english: p.english,
				installed: this.store.has(p.name),
			}));
	}
	get downloads() {
		return [...this.transfers.values()];
	}
	async install(name: string) {
		const pkg = (await this.catalog()).packages.get(name);
		if (!pkg || basePackages.includes(name))
			throw new LeafError("invalid_params", "没有此资源");
		try {
			await this.fetch([pkg]);
		} catch (err) {
			this.log.warn({ err, name }, "tex.install");
			throw new LeafError(
				"file_unavailable",
				err instanceof IntegrityError
					? "资源校验失败，请重试"
					: "资源下载失败，请检查网络后重试",
			);
		}
	}

	async fetch(
		packages: TexPackage[],
		owner?: TexProject,
		cancel?: AbortSignal,
	) {
		const signal = cancel
			? AbortSignal.any([this.controller.signal, cancel])
			: this.controller.signal;
		const installed = await this.store
			.install(
				packages.map((p) => p.name),
				(name, received, bytes) => {
					this.transfers.set(name, { name, received, bytes });
					this.updateTemplates(name, received);
				},
				signal,
			)
			.finally(() => {
				for (const p of packages) this.transfers.delete(p.name);
			});
		if (!installed.length || signal.aborted) return;
		const names = new Set(installed.map((p) => p.name));
		for (const project of this.active.values())
			if (project !== owner) project.installed(names);
	}

	async remove(name?: string, confirmation?: string) {
		const result: TexRemoval = { projects: [] };
		await this.store.remove(name, () => {
			const items = this.store.installed
				.filter((p) => !name || p.name === name)
				.map((p) => p.name);
			const affected = this.projects().filter(({ path }) =>
				this.usage(path).used.some((n) => items.includes(n)),
			);
			if (name && !affected.length) return true;
			const digest = hash("sha256", JSON.stringify([items, affected]));
			if (digest === confirmation) return true;
			result.projects = affected.map((p) => p.name);
			result.confirmation = digest;
			return false;
		});
		return result;
	}

	async inspect(path: string) {
		return scanTemplate(path, await this.catalog(), this.store.system);
	}
	prefetch(path: string, packages: TexPackage[]) {
		this.save(path, { used: packages.map((p) => p.name), fonts: [] });
		const small = packages.filter(
			(p) => !this.store.has(p.name) && p.size < large,
		);
		if (!small.length || total(small.map(download)) >= large) return;
		const progress = small.map((p) => ({ ...download(p), received: 0 }));
		this.templates.set(path, progress);
		void this.fetch(small)
			.catch((err) => this.log.warn({ err }, "tex.prefetch"))
			.finally(() => {
				this.templates.delete(path);
				this.active.get(path)?.progress([]);
			});
	}
	progress(path: string) {
		return this.templates.get(path) ?? [];
	}
	private updateTemplates(name: string, received: number) {
		for (const [path, items] of this.templates) {
			const item = items.find((i) => i.name === name);
			if (!item) continue;
			const changed =
				Math.floor((100 * received) / item.bytes) !==
				Math.floor((100 * item.received) / item.bytes);
			item.received = received;
			if (changed) this.active.get(path)?.progress(items);
		}
	}
}
