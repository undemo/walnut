import {
	action,
	type Candidate,
	type Language,
	type Model,
	type Pair,
	pair,
	type Translation,
	type TranslationQueue,
	translate,
} from "@leaf/bilingual";
import {
	type AlignmentEntry,
	type BlockId,
	type Direction,
	type DocUpdates,
	LeafError,
	type PatchView,
	type Term,
} from "@leaf/protocol";
import type { Logger } from "pino";
import type { Workspace } from "../../workspace/workspace.ts";
import type { PatchService } from "../patch.ts";
import * as groups from "./groups.ts";
import { proposal, requests } from "./proposal.ts";
import type { Group } from "./storage.ts";
import {
	candidates,
	current,
	entries,
	failure,
	ids,
	ordinary,
	other,
	type Plan,
	type Task,
	type View,
	view,
} from "./view.ts";

type Context = {
	log: Logger;
	ws: Workspace;
	groups: Group[];
	patches: PatchService;
	queue: TranslationQueue;
	model: Model;
	directionFor(slot: Language): Direction;
	retries: () => number;
	included: () => boolean;
	terms: () => Term[];
	available: () => boolean;
	moved: (text: string) => boolean;
	notify: () => void;
	persist: () => void;
};

/** Track one file's current block view and outstanding translations by identity. */
export class FileSync {
	v: View;
	readonly rows: Pair[];
	paired(v: View, previous: BlockId[], next: Pair[]) {
		this.v = v;
		const old = this.rows.filter((r) => previous.includes(r.en.id));
		const at = this.rows.findIndex((r) => r.en.id === previous[0]);
		for (const row of old) {
			const task = this.tasks.get(row.en.id) ?? this.tasks.get(row.zh.id);
			if (task) this.invalidate(task);
			this.rows.splice(this.rows.indexOf(row), 1);
		}
		for (const [i, row] of next.entries()) {
			const prior = old.find((r) => r.en.id === row.en.id) ?? old[i] ?? old[0];
			if (!prior) continue;
			row.pinned = prior.pinned;
			if (prior.en.text === row.en.text && prior.zh.text === row.zh.text)
				row.untranslated = prior.untranslated;
		}
		this.rows.splice(at, 0, ...next);
		groups.remember(this.ctx.groups, this.tasks);
		this.ctx.persist();
		this.ctx.notify();
	}
	private ctx: Context;
	private tasks = new Map<BlockId, Task>();
	private conflicts = new Set<BlockId>();
	private seq = 0;
	constructor(v: View, rows: Pair[], ctx: Context) {
		this.ctx = ctx;
		this.v = v;
		this.rows = rows;
		for (const group of ctx.groups) {
			const plan = groups.rebuild(v, rows, group);
			if (plan) this.register(plan);
			else
				for (const id of [...group.source, ...group.target])
					this.conflicts.add(id);
		}
	}
	entries() {
		return entries(this.v, this.rows, this.tasks, this.conflicts);
	}
	has(id: BlockId) {
		const includes = (part: { id: BlockId }) => part.id === id;
		return this.v.zh.parts.some(includes) || this.v.en.parts.some(includes);
	}
	private invalidate(task: Task) {
		for (const id of ids(task.plan)) {
			this.tasks.delete(id);
			this.ctx.queue.cancel(id);
		}
		const patch = task.proposal?.patch;
		if (patch) void this.ctx.patches.invalidate(patch.id);
	}
	close() {
		this.seq++;
		for (const task of new Set(this.tasks.values())) this.invalidate(task);
	}
	async refresh(lang: Language, origin: DocUpdates["origin"]) {
		const ticket = ++this.seq;
		const latest = await view(this.ctx.ws, this.v.en.path);
		if (ticket !== this.seq) return;
		const prev = this.v;
		this.v = latest;
		for (const task of new Set(this.tasks.values()))
			if (!current(latest, task.plan)) this.invalidate(task);
		const { plans, conflicts } = groups.changes(
			prev,
			latest,
			this.rows,
			lang,
			this.ctx.groups,
			this.tasks,
		);
		this.conflicts = conflicts;
		const user =
			this.ctx.included() && (origin === "user" || origin === "agent");

		for (const plan of plans) {
			if (user && plan.lang === lang) this.schedule(plan);
			else this.register(plan);
		}
		if (groups.remember(this.ctx.groups, this.tasks)) this.ctx.persist();
		if (user) this.edits(prev, lang);
		this.ctx.notify();
	}
	/** Only one side may have changed while the project was closed. */
	resume() {
		if (!this.ctx.included()) return;
		for (const { row, en, zh } of this.candidates()) {
			if (
				row.untranslated ||
				row.pinned ||
				en.copy ||
				zh.copy ||
				this.tasks.has(en.id) ||
				this.tasks.has(zh.id) ||
				this.conflicts.has(en.id) ||
				this.conflicts.has(zh.id)
			)
				continue;
			const changed = row.en.text !== en.text;
			if (changed === (row.zh.text !== zh.text)) continue;
			this.schedule(ordinary(this.v, row, changed ? "en" : "zh"));
		}
	}
	private edits(prev: View, lang: Language) {
		for (const row of this.rows) {
			const zh = this.v.zh.parts.find((b) => b.id === row.zh.id),
				en = this.v.en.parts.find((b) => b.id === row.en.id);
			if (!zh || !en || zh.copy || en.copy) continue;
			const changed = lang === "zh" ? zh : en;
			if (
				this.tasks.get(changed.id)?.plan.structure ||
				this.conflicts.has(changed.id)
			)
				continue;
			if (
				prev[lang].parts.find((b) => b.id === changed.id)?.text === changed.text
			)
				continue;
			const decision = action(row, zh.text, en.text, lang);
			if (decision !== "none")
				this.schedule(ordinary(this.v, row, lang, decision === "review"));
		}
	}
	private register(plan: Plan) {
		const task: Task = { plan, activity: "idle" };
		for (const id of ids(plan)) {
			const old = this.tasks.get(id);
			if (old) this.invalidate(old);
			this.tasks.set(id, task);
		}
		return task;
	}
	pin(id: BlockId, pinned: boolean) {
		const row = this.rows.find((r) => r.en.id === id);
		if (!row) throw new LeafError("anchor_lost", "未找到配对");
		if (row.pinned === pinned) return;
		row.pinned = pinned;
		for (const task of new Set(this.tasks.values())) {
			if (task.activity === "review" || task.plan.lang === "en") continue;
			if ([...task.plan.target, ...task.plan.source].some((b) => b.id === id)) {
				this.invalidate(task);
				if (task.plan.structure) this.register({ ...task.plan, review: true });
			}
		}
		this.ctx.persist();
		this.ctx.notify();
	}
	resolve(id: BlockId, choice: Language | "both") {
		const item = this.candidates().find(
			({ en, zh }) => en.id === id || zh.id === id,
		);
		if (!item) throw new LeafError("anchor_lost", "段落配对已改变");
		const { row, en, zh } = item;
		if (choice !== "both") {
			this.schedule(
				ordinary(this.v, row, choice, choice === "zh" && row.pinned),
				true,
			);
			return;
		}
		const pending = this.tasks.get(id);
		if (pending) this.invalidate(pending);
		this.rows[this.rows.indexOf(row)] = pair(zh, en, row.pinned);
		this.ctx.persist();
		this.ctx.notify();
	}
	request(id: BlockId, lang: Language) {
		const existing = this.tasks.get(id)?.plan;
		if (existing?.structure) return this.schedule(existing, true);
		const row = this.rows.find((r) => r.zh.id === id || r.en.id === id);
		if (!row || this.conflicts.has(id) || row[lang].id !== id)
			throw new LeafError("invalid_structure", "请先确认段落配对");
		this.schedule(ordinary(this.v, row, lang), true);
	}
	private schedule(plan: Plan, manual = false) {
		const task = this.register(plan),
			key = ids(plan)[0];
		if (!key) return;
		task.activity = "queued";
		this.ctx.notify();
		void this.ctx.queue
			.schedule(
				key,
				async (signal) => {
					if (
						plan.structure === "insert" &&
						plan.source.some((b) => this.ctx.moved(b.text))
					) {
						this.conflicts.add(key);
						task.activity = "idle";
						this.ctx.notify();
						return;
					}
					if (plan.structure !== "delete" && !this.ctx.available())
						throw new LeafError("model_unavailable", "未配置模型凭据");
					task.activity = "translating";
					this.ctx.notify();
					const results =
						plan.structure === "delete"
							? []
							: await translate(
									this.ctx.model,
									this.ctx.directionFor(plan.lang),
									requests(this.v, plan),
									this.ctx.terms(),
									signal,
									this.ctx.retries(),
								);
					signal.throwIfAborted();
					await this.submit(task, results, signal);
				},
				manual ? "manual" : "edit",
			)
			.catch((e) => this.failed(task, failure(e)));
	}
	private failed(task: Task, error: AlignmentEntry["error"], detail?: string) {
		if (error === "invalid_structure" || error === "invalid_translation")
			this.ctx.log.warn(
				{
					path: this.v.en.path,
					block: task.plan.source[0]?.id,
					error,
					reason: detail,
				},
				"translator.validation",
			);
		task.detail = detail;
		task.activity = "failed";
		task.error = error;
		task.proposal = undefined;
		this.ctx.notify();
	}
	private async submitted(task: Task, item: PatchView) {
		const { patch } = item;
		if (patch.status === "proposed") {
			task.proposal = item;
			task.activity = "review";
		} else {
			task.proposal = undefined;
			task.activity = "idle";
			if (patch.status === "accepted")
				for (const id of ids(task.plan)) this.tasks.delete(id);
			if (patch.status === "conflicted") this.failed(task, "version_conflict");
		}
		this.ctx.notify();
	}
	private async submit(
		task: Task,
		results: Translation[],
		signal: AbortSignal,
	) {
		const plan = task.plan;
		const output: string[] = [];
		let review = groups.requiresReview(this.v, this.rows, plan);
		if (review === undefined)
			throw new LeafError("version_conflict", "邻居已变更");
		for (const result of results) {
			if ("error" in result) {
				this.failed(task, result.error, result.detail);
				return "failed" as const;
			}
			review ||= result.review;
			output.push(result.text);
		}
		const valid = (latest = this.v) =>
			!signal.aborted &&
			groups.eligible(latest, this.rows, plan, review) &&
			ids(plan).every((id) => this.tasks.get(id) === task);
		if (!valid() || !current(this.v, plan)) return "skipped" as const;
		const p = proposal(this.ctx.ws, this.v, plan, output, {
			valid,
			changed: (item) => this.submitted(task, item),
			saved: (v, apply) => {
				if (!valid()) return;
				apply(this.rows);
				if (plan.structure) groups.remember(this.ctx.groups, this.tasks, task);
				const side = other(plan.lang);
				this.v = { ...this.v, [side]: v[side] };
				this.ctx.persist();
			},
		});
		const item = await this.ctx.patches.translate(p, !review);
		return item.patch.status === "accepted"
			? ("accepted" as const)
			: ("skipped" as const);
	}
	candidates() {
		return candidates(this.v, this.rows);
	}
	async commit(item: Candidate, result: Translation, signal: AbortSignal) {
		const { row, zh, en } = item;
		const lang = row.untranslated;
		if (!lang || !this.rows.includes(row) || row.pinned)
			return "skipped" as const;
		const plan = ordinary(this.v, row, lang, false);
		if (
			plan.source[0]?.text !== (lang === "zh" ? zh : en).text ||
			plan.target[0]?.text !== (lang === "zh" ? en : zh).text
		)
			return "skipped" as const;
		const task = this.register(plan);
		try {
			return await this.submit(task, [result], signal);
		} catch (error) {
			this.failed(task, failure(error));
			return "failed" as const;
		}
	}
}
