import { randomUUID } from "node:crypto";
import {
	initialize,
	link,
	type Model,
	rebind,
	TranslationQueue,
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
import type { Workspace } from "../../workspace/workspace.ts";
import type { AgentService } from "../agent.ts";
import type { HistoryService } from "../history.ts";
import { FileSync } from "./file.ts";
import {
	createFiles,
	emptyTable,
	Glossary,
	loadTable,
	saveTable,
	shadow,
	type Table,
} from "./storage.ts";
import { view } from "./view.ts";

type Broadcast = <K extends Notice>(event: K, payload: Payload<K>) => void;
type Progress = Payload<"bilingual.progress">;
type Options = {
	ws: Workspace;
	agent: AgentService;
	history: HistoryService;
	broadcast: Broadcast;
	log: Logger;
};

export class BilingualService {
	private options: Options;
	private files = new Map<FilePath, FileSync>();
	private table: Table | undefined;
	readonly glossary: Glossary;
	private queue = new TranslationQueue();
	private ready: Promise<void>;
	private error: LeafError | undefined;
	private available = false;
	private seq = 0;
	private starting = false;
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
		ws.on("batch", (origin) => {
			if (origin === "history") this.ready = this.reload();
		});
		ws.on("change", (e, paired) => {
			if (paired || e.origin === "translator" || e.origin === "history") return;
			const zh = e.path.startsWith(".leaf/zh/");
			const path = zh ? texPath.parse(e.path.slice(9)) : e.path;
			const file = this.files.get(path);
			if (file)
				void file.refresh(zh ? "zh" : "en", e.origin).catch((err) => {
					if (!(err instanceof LeafError && err.code === "version_conflict"))
						ws.emit("fault", err);
				});
		});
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
		this.available = (await this.options.agent.models()).models.length > 0;
		return this.available;
	}
	private model: Model = (system, user, signal) =>
		this.options.agent.translate(system, user, signal, this.options.log);
	private moved(path: FilePath, text: string) {
		return [...this.files.values()].some(
			(file) =>
				file.v.en.path !== path &&
				file.rows.some((row) => row.zh.text === text && !file.has(row.zh.id)),
		);
	}
	private async attach(paths: FilePath[], fresh: boolean) {
		const state = this.table,
			epoch = this.epoch;
		if (!state) return;
		const { ws, agent } = this.options;
		for (const path of paths) {
			const snapshot = await view(ws, path);
			if (epoch !== this.epoch) return;
			const rows = fresh
				? link(
						snapshot.zh.parts,
						snapshot.en.parts,
						state.direction === "zh-to-en" ? "zh" : "en",
					)
				: state.files[path];
			if (!rows) throw new LeafError("init_conflict", "中英文结构不一致");
			if (!fresh) rebind(rows, snapshot.zh.parts, snapshot.en.parts);
			state.files[path] = rows;
			state.groups[path] ??= [];
			this.files.set(
				path,
				new FileSync(snapshot, rows, {
					ws,
					patches: agent.patches,
					groups: state.groups[path],
					queue: this.queue,
					model: this.model,
					terms: () => this.glossary.get().entries,
					available: () => this.available,
					moved: (text) => this.moved(path, text),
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
			direction: this.table?.direction,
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
	async status(path: FilePath) {
		await this.file(path);
		if (!this.options.ws.blocks.has(path))
			throw new LeafError("file_unavailable", "源文件不可用");
		await this.models();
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
	async init(input: Params<"bilingual.init">) {
		await this.ready;
		if (this.error) throw this.error;
		if (this.starting || this.progress?.state === "running")
			throw new LeafError("init_busy", "初始化进行中");
		this.starting = true;
		try {
			if (!(await this.models()))
				throw new LeafError("model_unavailable", "未配置翻译模型凭据");
			if (!this.table) {
				const paths = await createFiles(
					this.options.ws,
					this.options.history,
					input,
				);
				this.table = emptyTable(input.direction);
				await this.attach(paths, true);
			} else if (
				this.table.direction !== input.direction ||
				("drafts" in input && input.drafts)
			)
				throw new LeafError(
					"init_conflict",
					"当前项目已初始化，请按原方向续做",
				);
			return this.start(input.direction);
		} finally {
			this.starting = false;
		}
	}
	private finish(direction: Progress["direction"]) {
		const { ws } = this.options;
		for (const file of this.files.values()) {
			const { path } = direction === "en-to-zh" ? file.v.zh : file.v.en;
			if (!ws.onDisk(path)) ws.save(path);
		}
	}
	private start(direction: Progress["direction"]) {
		const id = runId.parse(randomUUID()),
			controller = new AbortController();
		this.controller = controller;
		const entries = [...this.files.values()].flatMap((file) =>
			file.candidates(),
		);
		const report = (
			counts: Pick<Progress, "total" | "failed" | "accepted" | "skipped">,
			state: Progress["state"],
		) => {
			if (
				this.controller !== controller ||
				(controller.signal.aborted && state !== "cancelled")
			)
				return;
			if (state === "completed") this.finish(direction);
			this.progress = { ...counts, runId: id, direction, state };
			this.options.broadcast("bilingual.progress", this.progress);
		};
		void initialize(entries, {
			model: this.model,
			direction,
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
	cancel(id: Progress["runId"]) {
		if (id === this.progress?.runId && this.progress.state === "running") {
			this.controller?.abort();
			this.progress = { ...this.progress, state: "cancelled" };
			this.options.broadcast("bilingual.progress", this.progress);
		}
		return {};
	}
}
