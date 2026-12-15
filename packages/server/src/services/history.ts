import { randomUUID } from "node:crypto";
import { NativeHistory, type NativePlan, type NativeView } from "@leaf/native";
import {
	errorCode,
	type HistoryEntry,
	historyEntry,
	historyId,
	LeafError,
	methods,
	type Params,
	type Payload,
	type Repository,
	type RestoreRequest,
} from "@leaf/protocol";
import type { Logger } from "pino";
import { z } from "zod";
import { ignoreRules, target } from "../workspace/batch.ts";
import { windows } from "../workspace/paths.ts";
import type { Workspace } from "../workspace/workspace.ts";

const snapshot = z.object({ created: z.boolean(), entry: historyEntry });
function expired() {
	return new LeafError("history_undo_expired", "内容已更新或撤销已失效");
}
const nativeError = z.object({ code: errorCode, message: z.string() });
type RecordSource = Extract<HistoryEntry, { kind: "snapshot" }>["source"];

function decode(error: unknown) {
	if (error instanceof Error && error.message.startsWith("{")) {
		const parsed = nativeError.safeParse(JSON.parse(error.message));
		if (parsed.success)
			return new LeafError(parsed.data.code, parsed.data.message);
	}
	return error;
}

/** Serialize repository operations independently of interactive writes. */
export class HistoryService {
	private undo: (RestoreRequest & { token: string }) | undefined;
	private repo: InstanceType<typeof NativeHistory> | undefined;
	private state: Repository = {
		state: "missing",
		needsIgnore: false,
		oversized: [],
	};
	private timer: ReturnType<typeof setTimeout> | undefined;
	private tail: Promise<void>;
	private closed = false;
	private readonly ws: Workspace;
	private readonly notify: (event: Payload<"history.changed">) => void;
	private readonly delay: number;
	private readonly log: Logger | undefined;
	constructor(
		ws: Workspace,
		notify: HistoryService["notify"],
		delay = 120_000,
		log?: Logger,
		auto = false,
	) {
		this.ws = ws;
		this.notify = notify;
		this.delay = delay;
		this.log = log;
		this.tail = this.connect(auto);
		ws.on("batch", (source) => this.changed(source));
		ws.on("change", (e) => this.changed(e.origin));
		ws.on("files", (_, source) => this.changed(source));
	}
	private changed(source: string) {
		if (source === "history") return;
		this.undo = undefined;
		this.schedule();
	}
	private async connect(auto: boolean) {
		try {
			this.repo = await NativeHistory.open(this.ws.root, auto);
			if (auto) await this.updateIgnore();
			const scan = await this.repo.scan();
			this.state = {
				state: "ready",
				needsIgnore: !!(await ignoreRules(this.ws.root)),
				oversized: scan.oversized,
			};
		} catch (err) {
			this.repo = undefined;
			const reason = decode(err);
			if (reason instanceof LeafError && reason.code === "history_disabled")
				return;
			this.state.state = "unavailable";
			this.ws.emit("fault", reason);
		}
	}
	async status() {
		await this.tail;
		return this.state;
	}
	checkPaths(paths: string[]) {
		return this.enqueue(async () => {
			await this.active.scan(paths);
		});
	}
	private async updateIgnore() {
		const write = await ignoreRules(this.ws.root);
		if (write)
			await this.ws.apply("history", {
				writes: [write],
				revision: this.ws.revision,
				before: null,
			});
	}
	init() {
		return this.enqueue(async () => {
			const repo = await NativeHistory.open(this.ws.root, true);
			await this.updateIgnore();
			const scan = await repo.scan();
			this.repo = repo;
			this.state = {
				state: "ready",
				needsIgnore: false,
				oversized: scan.oversized,
			};
			this.notify({ repository: this.state });
			return this.state;
		});
	}
	private enqueue<T>(job: () => Promise<T>) {
		const outcome = this.tail.then(job).catch((err) => {
			throw decode(err);
		});
		this.tail = outcome.then(
			() => {},
			() => {},
		);
		return outcome;
	}
	private get active() {
		if (!this.repo)
			throw new LeafError(
				this.state.state === "missing"
					? "history_disabled"
					: "history_unavailable",
				"项目历史尚不可用",
			);
		return this.repo;
	}
	private schedule() {
		if (!this.repo || this.closed) return;
		clearTimeout(this.timer);
		this.timer = setTimeout(
			() =>
				void this.snapshot("idle").catch((err) => {
					this.ws.emit("fault", err);
					if (err instanceof LeafError && err.code === "version_conflict") {
						this.schedule();
						return;
					}
					this.notify({
						error:
							err instanceof LeafError
								? { code: err.code, message: err.message }
								: { code: "internal_error", message: "快照失败" },
					});
				}),
			this.delay,
		);
	}
	private async capture(required?: string[]) {
		const scan = await this.active.scan(required);
		const oversized = scan.oversized;
		if (JSON.stringify(oversized) !== JSON.stringify(this.state.oversized)) {
			this.state = { ...this.state, oversized };
			this.notify({ repository: this.state });
		}
		const { unsaved, revision, blocks } = this.ws.historyInput();
		const view = await this.active.capture(scan, unsaved, await blocks);
		return { view, revision };
	}
	snapshot(source: RecordSource, required?: string[]) {
		const start = performance.now();
		return this.enqueue(async () => {
			const { view } = await this.capture(required);
			const { created, entry } = snapshot.parse(
				await this.active.snapshot(view, source),
			);
			if (created) this.notify({ entry });
			const { id } = entry;
			this.log?.info(
				{ id, source, totalMs: performance.now() - start },
				"history.snapshot",
			);
			return id;
		});
	}
	list({ path, cursor, limit }: Params<"history.list">) {
		if (windows && path) target(this.ws.root, path);
		return this.enqueue(async () =>
			methods["history.list"].result.parse(
				await this.active.list(path, cursor, limit),
			),
		);
	}
	diff({ from, to, path }: Params<"history.diff">) {
		if (windows && path) target(this.ws.root, path);
		return this.enqueue(async () => {
			const view =
				from === "current" || to === "current"
					? (await this.capture()).view
					: undefined;
			return methods["history.diff"].result.parse(
				await this.active.diff(from, to, path, view),
			);
		});
	}
	createMilestone({ name }: Params<"history.createMilestone">) {
		return this.enqueue(async () => {
			this.ws.flush();
			await this.ws.blocks.current();
			const { view, revision } = await this.capture();
			const entry = historyEntry.parse(await this.active.milestone(view, name));
			this.undo = undefined;
			if (this.ws.revision === revision) {
				clearTimeout(this.timer);
				this.timer = undefined;
			}
			this.notify({ entry });
			return entry;
		});
	}
	restore(params: Params<"history.restore">) {
		return this.enqueue(async () => {
			const inverse = "undo" in params;
			const request = inverse ? this.undo : params;
			if (!request || (inverse && this.undo?.token !== params.undo))
				throw expired();
			this.ws.flush();
			await this.ws.blocks.current();
			const { view, revision } = await this.capture();
			if (inverse && request !== this.undo) throw expired();
			try {
				return await this.apply(request, view, revision, inverse);
			} catch (err) {
				const cause = decode(err);
				if (
					inverse &&
					cause instanceof LeafError &&
					cause.code === "version_conflict"
				)
					throw expired();
				throw cause;
			}
		});
	}
	private async apply(
		request: RestoreRequest,
		view: NativeView,
		revision: number,
		inverse: boolean,
	) {
		const { entry, scope, currentTree } = request;
		if (windows && scope !== "project") target(this.ws.root, scope.path);
		// With the entire post-edit tree pinned, the file preimage also reverses a removed paragraph.
		const plan = await this.active.plan(
			view,
			currentTree,
			entry,
			scope === "project" ? undefined : scope.path,
			!inverse && scope !== "project" && "blockId" in scope
				? scope.blockId
				: undefined,
		);
		const before = historyId.parse(
			await this.active.snapshot(view, "restore-before"),
		);
		this.undo = undefined;
		await this.ws.apply("history", { writes: plan.writes, revision, before });
		this.schedule();
		this.notify({ restored: true });
		const undo = inverse ? null : await this.arm(view, plan, before, scope);
		return methods["history.restore"].result.parse({ undo, files: plan.files });
	}
	private async arm(
		view: NativeView,
		plan: NativePlan,
		entry: HistoryEntry["id"],
		scope: RestoreRequest["scope"],
	) {
		const revision = this.ws.revision;
		try {
			const currentTree = await this.active.afterTree(
				view,
				plan.tree,
				await this.ws.blocks.freeze(),
			);
			if (revision !== this.ws.revision) return null;
			const token = randomUUID();
			this.undo = { token, entry, scope, currentTree };
			return token;
		} catch (error) {
			this.ws.emit("fault", error);
			throw new LeafError("history_incomplete", "已写入，未能建立撤销记录", {
				before: entry,
				written: plan.writes.map((w) => w.path),
			});
		}
	}
	async checkpoint() {
		if (!this.timer) return;
		clearTimeout(this.timer);
		await this.snapshot("idle");
	}
	async close() {
		this.closed = true;
		clearTimeout(this.timer);
		await this.tail;
	}
}
