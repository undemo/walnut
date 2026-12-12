import { randomUUID } from "node:crypto";
import { ChangeSet } from "@codemirror/state";
import type { AgentSession } from "@leaf/agent";
import {
	LeafError,
	type Params,
	type Patch,
	type PatchView,
	patchId,
	type Result,
	type Session,
	update,
} from "@leaf/protocol";
import type { WorkspacePort } from "@leaf/workspace-port";
import type { Workspace } from "../workspace/workspace.ts";
import { targetSpan } from "./agentSource.ts";
import type { HistoryService } from "./history.ts";

type Reason = Extract<Patch, { status: "conflicted" }>["reason"];
type Review = Result<"patch.accept">;
type Position = NonNullable<PatchView["location"]>;

function notFound(): never {
	throw new LeafError("patch_not_found", "补丁不存在");
}
function open(p: Patch) {
	if (p.status !== "proposed")
		throw new LeafError("patch_closed", "补丁已处理");
	return p;
}
function conflict(p: Patch, reason: Reason): Patch {
	return { ...p, status: "conflicted", reason };
}

/** Serialize review decisions, never model generation or ordinary user edits. */
export class PatchService {
	private readonly ws: Workspace;
	private readonly sessions: Map<Session["id"], AgentSession>;
	private readonly history: Pick<HistoryService, "status" | "snapshot">;
	private readonly notify: (item: PatchView) => void;
	private tail = Promise.resolve();
	constructor(
		ws: Workspace,
		sessions: PatchService["sessions"],
		history: PatchService["history"],
		notify: PatchService["notify"],
	) {
		this.ws = ws;
		this.sessions = sessions;
		this.history = history;
		this.notify = notify;
	}
	private enqueue<T>(job: () => Promise<T>) {
		const result = this.tail.then(job);
		this.tail = result.then(
			() => {},
			() => {},
		);
		return result;
	}
	async close() {
		await this.tail;
	}
	private find(id: Patch["id"]) {
		for (const session of this.sessions.values()) {
			const p = session.patches.get(id);
			if (p) return p;
		}
		return notFound();
	}
	private async save(patch: Patch, location?: Position) {
		const owner = this.sessions.get(patch.sessionId) ?? notFound();
		await owner.record(patch);
		const item = location ? { patch, location } : { patch };
		this.notify(item);
		return item;
	}
	private async locate(p: Patch): Promise<Position | Reason> {
		const loc = await this.ws.resolve(p.anchor);
		if (loc.status === "lost") return "anchor_lost";
		const { version, range } = loc;
		this.ws.blocks.check(loc.path, version);
		if (this.ws.read(loc.path).text.slice(range.from, range.to) !== p.before)
			return "text_changed";
		return { version, range };
	}
	private async view(patch: Patch): Promise<PatchView> {
		if (patch.status !== "proposed") return { patch };
		const location = await this.locate(patch);
		return typeof location === "string" ? { patch } : { patch, location };
	}
	propose(sessionId: Session["id"]): WorkspacePort["propose"] {
		return (target, edit, signal) =>
			this.enqueue(async () => {
				const span = await targetSpan(this.ws, target);
				const p: Patch = {
					...span,
					...edit,
					origin: "agent",
					id: patchId.parse(randomUUID()),
					sessionId,
					createdAt: Date.now(),
					status: "proposed",
				};
				const location = await this.locate(p);
				if (typeof location === "string")
					throw new LeafError("anchor_lost", "原文已变化");
				signal?.throwIfAborted();
				await this.save(p, location);
				return p.id;
			});
	}
	async list({ sessionId, status }: Params<"patch.list">) {
		const session = this.sessions.get(sessionId);
		if (!session) throw new LeafError("session_not_found", "会话不存在");
		const patches = [...session.patches.values()].filter(
			(p) => !status || status === p.status,
		);
		return { items: await Promise.all(patches.map((p) => this.view(p))) };
	}
	reject(id: Patch["id"]) {
		return this.enqueue(async () => ({
			item: await this.save({ ...open(this.find(id)), status: "rejected" }),
		}));
	}
	accept(id: Patch["id"]) {
		return this.enqueue(() => this.review(open(this.find(id))));
	}
	acceptAll({ sessionId, ids }: Params<"patch.acceptAll">) {
		return this.enqueue(async () => {
			const session = this.sessions.get(sessionId);
			if (!session) throw new LeafError("session_not_found", "会话不存在");
			const selected = new Set(ids);
			const patches = [...session.patches.values()].filter((p) =>
				selected.has(p.id),
			);
			if (patches.length !== ids.length) notFound();
			for (const p of patches) open(p);
			const results: Review[] = [];
			for (const p of patches) {
				const current = this.find(p.id);
				const result = await this.review(current);
				results.push(result);
				if (result.outcome === "snapshot_failed") break;
			}
			return { results };
		});
	}
	private async others(p: Patch, pos: Position) {
		const pending: Patch[] = [];
		for (const session of this.sessions.values())
			for (const other of session.patches.values()) {
				if (
					other.status === "proposed" &&
					other.id !== p.id &&
					other.anchor.path === p.anchor.path
				)
					pending.push(other);
			}
		return Promise.all(
			pending.map(async (other) => {
				const loc = await this.locate(other);
				if (typeof loc === "string") return conflict(other, loc);
				const overlap =
					loc.range.from < pos.range.to && pos.range.from < loc.range.to;
				return overlap ? conflict(other, "overlap") : other;
			}),
		);
	}
	private async refresh(p: Patch) {
		if (p.status === "conflicted") return this.save(p);
		const loc = await this.locate(p).catch((error: unknown) => {
			if (error instanceof LeafError && error.code === "version_conflict")
				return null;
			throw error;
		});
		if (!loc) return this.notify({ patch: p });
		if (typeof loc === "string") return this.save(conflict(p, loc));
		this.notify({ patch: p, location: loc });
	}
	private apply(p: Patch, { version, range }: Position) {
		const { path } = p.anchor;
		this.ws.scan("poll");
		this.ws.blocks.check(path, version);
		const { text } = this.ws.read(path);
		const changes = ChangeSet.of({ ...range, insert: p.after }, text.length);
		const updates = [
			update.parse({ clientID: p.id, changes: changes.toJSON() }),
		];
		if (!this.ws.apply("agent", { path, version, updates }).accepted)
			throw new LeafError("version_conflict", "源码已更新，请重新审阅");
	}
	private async review(p: Patch): Promise<Review> {
		if (p.status === "conflicted")
			return { outcome: "conflicted", item: { patch: p } };
		const { state } = await this.history.status();
		if (state !== "ready")
			throw new LeafError(
				state === "missing" ? "history_disabled" : "history_unavailable",
				"请先启用项目历史",
			);
		this.ws.scan("poll");
		const loc = await this.locate(p);
		if (typeof loc === "string")
			return { outcome: "conflicted", item: await this.save(conflict(p, loc)) };
		const others = await this.others(p, loc);
		this.apply(p, loc);
		const snapshot = this.history.snapshot("agent").catch(() => null);
		const item = await this.save({ ...p, status: "accepted" });
		for (const other of others) await this.refresh(other);
		const snapshotId = await snapshot;
		return snapshotId
			? { outcome: "accepted", item, snapshotId }
			: {
					outcome: "snapshot_failed",
					item,
					snapshotError: "修改已写入，历史快照失败，请检查仓库状态",
				};
	}
}
