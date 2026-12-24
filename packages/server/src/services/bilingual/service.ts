import { randomUUID } from "node:crypto";
import {
	initialize,
	type Language,
	type Model,
	protect,
	TranslationQueue,
	translationRoute,
} from "@leaf/bilingual";
import {
	type BlockId,
	type FilePath,
	LeafError,
	type Notice,
	type Params,
	type Payload,
	runId,
	texPath,
} from "@leaf/protocol";
import type { Logger } from "pino";
import { expected } from "../../workspace/batch.ts";
import type { Workspace } from "../../workspace/workspace.ts";
import type { AgentService } from "../agent.ts";
import type { HistoryService } from "../history.ts";
import { manuscript } from "../outline.ts";
import { FileSync } from "./file.ts";
import {
	align,
	createFiles,
	emptyTable,
	Glossary,
	loadTable,
	remap,
	saveTable,
	shadow,
	type Table,
	write,
} from "./storage.ts";
import { bind, moved, view } from "./view.ts";

type Broadcast = <K extends Notice>(event: K, payload: Payload<K>) => void;
type Progress = Payload<"bilingual.progress">;
type Options = {
	counter: { requests: number };
	ws: Workspace;
	agent: AgentService;
	history: HistoryService;
	broadcast: Broadcast;
	log: Logger;
};

function language(ws: Workspace) {
	const text = [...manuscript(ws)]
		.map((path) => {
			const content = ws.read(path).text;
			const body = content.split(/\\begin\s*\{document\}/).at(-1) ?? content;
			return protect(body.replace(/%.*$/gm, "")).text;
		})
		.join(" ");
	const han = text.match(/\p{Script=Han}/gu)?.length ?? 0;
	const words = text.match(/[a-z]+/gi)?.length ?? 0;
	return han > words ? "zh" : "en";
}

export class BilingualService {
	private options: Options;
	private files = new Map<FilePath, FileSync>();
	private table: Table | undefined;
	readonly glossary: Glossary;
	private queue = new TranslationQueue();
	private ready: Promise<void>;
	private error: LeafError | undefined;
	private available = false;
	retries = 3;
	private scope: Set<FilePath> | undefined;
	private seq = 0;
	private refreshing = 0;
	private starting = false;
	private pauseOnDisconnect = false;
	private progress: Progress | undefined;
	private controller: AbortController | undefined;
	private epoch = 0;

	constructor(options: Options) {
		this.options = options;
		options.agent.patches.bilingual = this;
		const { ws } = options;
		this.glossary = new Glossary(ws, (g) =>
			options.broadcast("bilingual.glossary.changed", g),
		);
		this.ready = this.reload();
		const rescan = () => {
			if (!this.scope) return;
			const next = manuscript(ws);
			if (
				next.size === this.scope.size &&
				[...next].every((path) => this.scope?.has(path))
			)
				return;
			this.scope = next;
			this.notify(ws.mainFile);
		};
		ws.on("saved", (p) => {
			if (this.scope?.has(p)) rescan();
		});
		ws.on("files", () => queueMicrotask(rescan));
		ws.on("batch", (origin, writes) => {
			if (
				this.table &&
				writes?.some((w) => w.path === align) &&
				origin === "user"
			) {
				const paths = remap(this.table, writes, (p) => {
					this.files.get(p)?.close();
					this.files.delete(p);
				});
				this.ready = this.attach(paths, false).catch(() => {
					this.error = new LeafError("bilingual_io", "无法迁移双语文件");
				});
			}
			if (origin === "history") this.ready = this.reload();
		});
		ws.on("change", (e, paired) => {
			if (paired || e.origin === "translator" || e.origin === "history") return;
			const zh = e.path.startsWith(".leaf/zh/");
			const path = zh ? texPath.parse(e.path.slice(9)) : e.path;
			const file = this.files.get(path);
			if (file) {
				this.refreshing++;
				void file
					.refresh(zh ? "zh" : "en", e.origin)
					.catch((err) => {
						if (!(err instanceof LeafError && err.code === "version_conflict"))
							ws.emit("fault", err);
					})
					.finally(() => {
						this.refreshing--;
					});
			}
		});
	}
	get busy() {
		return (
			this.refreshing > 0 ||
			this.starting ||
			this.progress?.state === "running" ||
			this.queue.busy
		);
	}
	close() {
		this.epoch++;
		this.controller?.abort();
		this.queue.clear();
		for (const file of this.files.values()) file.close();
		this.files.clear();
	}
	private async reload() {
		const old = [...this.files.keys()];
		this.close();
		this.progress = undefined;
		this.error = undefined;
		const epoch = this.epoch;
		try {
			this.table = loadTable(this.options.ws.root);
			this.scope =
				this.table?.direction === "en-to-zh"
					? manuscript(this.options.ws)
					: undefined;
			if (this.table) {
				await this.models();
				if (epoch !== this.epoch) return;
				await this.attach(
					Object.keys(this.table.files).map((p) => texPath.parse(p)),
					false,
				);
			}
			for (const path of old)
				if (!this.files.has(path) && this.options.ws.blocks.has(path))
					this.notify(path);
			if (old.length)
				this.options.broadcast(
					"bilingual.glossary.changed",
					this.glossary.get(),
				);
		} catch {
			this.error = new LeafError(
				"bilingual_io",
				"无法载入双语文件，请检查路径和对齐表",
			);
		}
	}
	private async models() {
		this.available = await this.options.agent.translatorAvailable();
		return this.available;
	}
	private model: Model = (system, user, signal) => {
		this.options.counter.requests++;
		return this.options.agent.translate(system, user, signal, this.options.log);
	};
	private async attach(
		paths: FilePath[],
		fresh: boolean,
		sourceSlot?: Language,
	) {
		const state = this.table,
			epoch = this.epoch;
		if (!state) return;
		const { ws, agent } = this.options;
		for (const path of paths) {
			const snapshot = await view(ws, path);
			if (epoch !== this.epoch) return;
			const { rows, groups } = bind(state, path, snapshot, fresh, sourceSlot);
			this.files.set(
				path,
				new FileSync(snapshot, rows, {
					log: this.options.log,
					ws,
					patches: agent.patches,
					groups,
					queue: this.queue,
					model: this.model,
					directionFor: (slot) => translationRoute(state, slot).direction,
					retries: () => this.retries,
					included: () => !this.scope || this.scope.has(path),
					terms: () => this.glossary.get().entries,
					available: () => this.available,
					moved: (text) => moved(this.files, path, text),
					notify: () => this.notify(path),
					persist: () => saveTable(ws, state),
				}),
			);
			this.notify(path);
		}
		if (fresh) saveTable(ws, state);
	}
	private snapshot(path: FilePath): Payload<"bilingual.changed"> {
		const file = this.files.get(path);
		return {
			path,
			seq: ++this.seq,
			available: this.available,
			requests: this.options.counter.requests,
			unfinished:
				!!this.table &&
				[...(this.scope ?? this.files.keys())].some(
					(p) =>
						!this.table?.files[p] ||
						this.table.files[p]?.some((row) => row.untranslated),
				),
			pairedPath: file ? undefined : this.files.keys().next().value,
			direction: this.table && translationRoute(this.table).direction,
			enVersion: file?.v.en.version ?? this.options.ws.version(path),
			entries: file?.entries() ?? [],
			...(file
				? { shadow: { path: shadow(path), version: file.v.zh.version } }
				: {}),
			progress: this.progress,
		};
	}
	private notify(path: FilePath) {
		this.options.broadcast("bilingual.changed", this.snapshot(path));
	}
	async file(path: FilePath) {
		await this.ready;
		if (this.error) throw this.error;
		return this.files.get(path);
	}
	async status(path: FilePath, resume = false) {
		await this.file(path);
		if (!this.options.ws.blocks.has(path))
			throw new LeafError("file_unavailable", "源文件不可用");
		await this.models();
		if (this.scope) this.scope = manuscript(this.options.ws);
		if (resume && this.available)
			for (const file of this.files.values()) file.resume();
		return this.snapshot(path);
	}
	async registered(path: FilePath) {
		await this.ready;
		if (!this.files.has(texPath.parse(path.slice(9))))
			throw new LeafError("file_unavailable", "影子文档未登记");
	}
	async find(id: BlockId, model = false) {
		await this.ready;
		if (this.error) throw this.error;
		if (model && !(await this.models()))
			throw new LeafError("model_unavailable", "未配置翻译模型凭据");
		for (const file of this.files.values()) if (file.has(id)) return file;
		throw new LeafError("anchor_lost", "未找到对应段落");
	}
	async resolve({
		id,
		choice,
		enVersion,
		zhVersion,
	}: Params<"bilingual.resolve">) {
		const file = await this.find(id, choice !== "both");
		const table = this.idleTable();
		const { ws, history } = this.options;
		const { en, zh } = file.v;
		const row = file.entries().find((e) => e.en?.id === id || e.zh?.id === id);
		if (
			!table ||
			!row ||
			row.status !== "conflict" ||
			(row.changes ? choice === "rebuild" : choice !== "rebuild")
		)
			throw new LeafError("version_conflict", "配对已变化，请重新查看");
		ws.flush();
		const stamp = expected(ws.root, zh.path);
		const revision = ws.revision;
		const before = await history.snapshot("idle", [en.path, zh.path, align]);
		ws.blocks.check(en.path, enVersion);
		ws.blocks.check(zh.path, zhVersion);
		if (
			enVersion !== en.version ||
			zhVersion !== zh.version ||
			ws.revision !== revision ||
			this.files.get(en.path) !== file
		)
			throw new LeafError("version_conflict", "内容已变化，请重新查看");
		if (choice !== "rebuild") {
			file.resolve(id, choice);
			return {};
		}
		this.starting = true;
		try {
			await ws.apply("translator", {
				before,
				revision,
				writes: [write(zh.path, en.text, stamp)],
			});
			file.close();
			table.groups[en.path] = [];
			await this.attach([en.path], true, "en");
			this.start(table, en.path);
			return {};
		} finally {
			this.starting = false;
		}
	}
	async fileTable() {
		await this.ready;
		return this.idleTable();
	}
	private idleTable() {
		if (this.error) throw this.error;
		if (this.starting || this.progress?.state === "running")
			throw new LeafError("init_busy", "初始化进行中");
		return this.table;
	}
	async init(request: Params<"bilingual.init">) {
		await this.ready;
		this.idleTable();
		const input =
			request.direction === "auto"
				? { direction: this.table?.direction ?? ("en-to-zh" as const) }
				: request;
		this.starting = true;
		try {
			if (!(await this.models()))
				throw new LeafError("model_unavailable", "未配置翻译模型凭据");
			if (
				this.table &&
				(this.table.direction !== input.direction ||
					("drafts" in input && input.drafts))
			)
				throw new LeafError(
					"init_conflict",
					"当前项目已初始化，请按原方向续做",
				);
			if (!this.table || input.direction === "en-to-zh") {
				const { ws, history } = this.options;
				const paths = await createFiles(ws, history, input, this.table);
				if (!this.table) {
					this.table = emptyTable(input.direction);
					if (request.direction === "auto")
						this.table.sourceLanguage = language(ws);
				}
				if (input.direction === "en-to-zh") this.scope = manuscript(ws);
				if (paths.length) await this.attach(paths, true);
			}
			this.pauseOnDisconnect = request.direction === "auto";
			return this.start(this.table);
		} finally {
			this.starting = false;
		}
	}
	private finish(targetSlot: Language) {
		const { ws } = this.options;
		for (const file of this.files.values()) {
			const { path } = file.v[targetSlot];
			if (!ws.onDisk(path)) ws.save(path);
		}
	}
	private start(table: Table, rebuild?: FilePath) {
		const route = translationRoute(table, rebuild ? "en" : undefined);
		const id = runId.parse(randomUUID()),
			controller = new AbortController();
		this.controller = controller;
		const entries = [...this.files.values()].flatMap((file) => {
			const path = file.v.en.path;
			const included = rebuild
				? path === rebuild
				: !this.scope || this.scope.has(path);
			return included ? file.candidates() : [];
		});
		const report = (
			counts: Pick<Progress, "total" | "failed" | "accepted" | "skipped">,
			state: Progress["state"],
		) => {
			if (
				this.controller !== controller ||
				(controller.signal.aborted && state !== "cancelled")
			)
				return;
			if (state === "completed") this.finish(route.targetSlot);
			this.progress = {
				...counts,
				runId: id,
				direction: route.direction,
				state,
			};
			this.options.broadcast("bilingual.progress", this.progress);
		};
		void initialize(entries, {
			model: this.model,
			retries: this.retries,
			route,
			terms: this.glossary.get().entries,
			queue: this.queue,
			signal: controller.signal,
			progress: (c) => report(c, "running"),
			commit: async (item, result, signal) => {
				const file = this.files.get(item.en.path);
				return file ? file.commit(item, result, signal) : "skipped";
			},
		})
			.then((c) => report(c, "completed"))
			.catch((err) => {
				this.cancel(id);
				this.options.ws.emit("fault", err);
			});
		if (!this.progress) throw new LeafError("bilingual_io", "初始化未能启动");
		return this.progress;
	}
	pause() {
		if (this.pauseOnDisconnect && this.progress)
			this.cancel(this.progress.runId);
	}
	cancel(id: Progress["runId"]) {
		if (id === this.progress?.runId && this.progress.state === "running") {
			this.controller?.abort();
			this.progress = { ...this.progress, state: "cancelled" };
			if (this.table) this.finish(translationRoute(this.table).targetSlot);
			this.options.broadcast("bilingual.progress", this.progress);
		}
		return {};
	}
}
