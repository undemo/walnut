import { ChangeSet } from "@codemirror/state";
import type { AgentSession } from "@leaf/agent";
import {
	LeafError,
	type Params,
	type Patch,
	type PatchView,
	type Result,
	type Session,
	update,
} from "@leaf/protocol";
import type { WorkspacePort } from "@leaf/workspace-port";
import { edits } from "../workspace/document.ts";
import type { Workspace } from "../workspace/workspace.ts";
import {
	locatePair,
	type Position,
	shown,
	writePair,
} from "./bilingual/agent.ts";
import type { TranslationProposal } from "./bilingual/proposal.ts";
import type { BilingualService } from "./bilingual/service.ts";
import type { HistoryService } from "./history.ts";
import { agentPatch, touched } from "./patch-target.ts";

type Reason = Extract<Patch, { status: "conflicted" }>["reason"];
type Review = Result<"patch.accept">;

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

/** Serialize review decisions and reads so opening the panel cannot observe a half-applied patch. */
export class PatchService {
	bilingual?: BilingualService;
	private readonly ws: Workspace;
	private readonly sessions: Map<Session["id"], AgentSession>;
	private readonly history: Pick<HistoryService, "status" | "snapshot">;
	private readonly notify: (item: PatchView) => void;
	private translations = new Map<Patch["id"], TranslationProposal>();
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
		const proposal = this.translations.get(id);
		if (proposal) return proposal.patch;
		for (const session of this.sessions.values()) {
			const p = session.patches.get(id);
			if (p) return p;
		}
		return notFound();
	}
	private async save(patch: Patch, location?: Position) {
		const item = shown(patch, location);
		if (patch.origin === "agent") {
			const owner = this.sessions.get(patch.sessionId) ?? notFound();
			await owner.record(patch);
		} else {
			const proposal = this.translations.get(patch.id) ?? notFound();
			proposal.patch = patch;
			if (patch.status !== "proposed") this.translations.delete(patch.id);
			await proposal.update(item);
		}
		this.notify(item);
		return item;
	}
	private async locate(p: Patch): Promise<Position | Reason> {
		const loc = await this.ws.resolve(p.anchor);
		if (loc.status === "lost") return "anchor_lost";
		const { version } = loc;
		const proposal = this.translations.get(p.id);
		const range = proposal ? await proposal.range(loc) : loc.range;
		if (!range) return "text_changed";
		this.ws.blocks.check(loc.path, version);
		if (this.ws.read(loc.path).text.slice(range.from, range.to) !== p.before)
			return "text_changed";
		if (p.origin === "agent" && p.zh) {
			const zh = await locatePair(this.ws, this.bilingual, p);
			if (!zh) return "text_changed";
			return { version, range, zh };
		}
		return { version, range };
	}
	translate(proposal: TranslationProposal, auto: boolean) {
		return this.enqueue(async () => {
			const p = proposal.patch;
			this.translations.set(p.id, proposal);
			try {
				if (auto) return (await this.commit(p, false)).item;
				const position = await this.locate(p);
				return typeof position === "string"
					? this.save(conflict(p, position))
					: this.save(p, position);
			} catch (error) {
				this.translations.delete(p.id);
				throw error;
			}
		});
	}
	invalidate(id: Patch["id"]) {
		return this.enqueue(async () => {
			const proposal = this.translations.get(id);
			if (proposal) await this.save(conflict(proposal.patch, "text_changed"));
		});
	}
	private async view(patch: Patch): Promise<PatchView> {
		if (patch.status !== "proposed") return { patch };
		const location = await this.locate(patch);
		return shown(patch, typeof location === "string" ? undefined : location);
	}
	propose(sessionId: Session["id"]): WorkspacePort["propose"] {
		return (target, edit, signal) =>
			this.enqueue(async () => {
				const p = await agentPatch(
					this.ws,
					this.bilingual,
					sessionId,
					target,
					edit,
				);
				const location = await this.locate(p);
				if (typeof location === "string")
					throw new LeafError("anchor_lost", "原文已变化");
				signal?.throwIfAborted();
				await this.save(p, location);
				return p.id;
			});
	}
	list({ sessionId, status }: Params<"patch.list">) {
		return this.enqueue(async () => {
			const session = this.sessions.get(sessionId);
			if (!session) throw new LeafError("session_not_found", "会话不存在");
			const patches = [...session.patches.values()].filter(
				(p) => !status || status === p.status,
			);
			return { items: await Promise.all(patches.map((p) => this.view(p))) };
		});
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
		const intersects = touched(p, pos);
		for (const { patch } of this.translations.values())
			if (patch.id !== p.id && intersects(patch)) pending.push(patch);
		for (const session of this.sessions.values())
			for (const other of session.patches.values()) {
				if (
					other.status === "proposed" &&
					other.id !== p.id &&
					intersects(other)
				)
					pending.push(other);
			}
		return Promise.all(
			pending.map(async (other) => {
				const loc = await this.locate(other);
				if (typeof loc === "string") return conflict(other, loc);
				return intersects(other, loc) ? conflict(other, "overlap") : other;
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
		this.notify(shown(p, loc));
	}
	private apply(p: Patch, { version, range }: Position) {
		const { path } = p.anchor;
		this.ws.scan("poll");
		this.ws.blocks.check(path, version);
		const { text } = this.ws.read(path);
		const specs =
			p.origin === "translator"
				? edits(p.before, p.after, range.from)
				: { ...range, insert: p.after };
		const changes = ChangeSet.of(specs, text.length);
		const updates = [
			update.parse({ clientID: p.id, changes: changes.toJSON() }),
		];
		if (p.origin === "translator" && !this.translations.get(p.id)?.valid())
			throw new LeafError("version_conflict", "译文来源已更新");
		if (!this.ws.apply(p.origin, { path, version, updates }).accepted)
			throw new LeafError("version_conflict", "源码已更新，请重新审阅");
	}
	private async commit(p: Patch, immediate: boolean) {
		const { state } = await this.history.status();
		if (state !== "ready")
			throw new LeafError(
				state === "missing" ? "history_disabled" : "history_unavailable",
				"请先启用项目历史",
			);
		this.ws.scan("poll");
		const loc = await this.locate(p);
		if (typeof loc === "string")
			return { item: await this.save(conflict(p, loc)) };
		const others = await this.others(p, loc);
		let paired = true;
		if (p.origin === "agent" && p.zh)
			paired = await writePair(this.ws, this.bilingual, p, loc);
		else this.apply(p, loc);
		let snapshot =
			p.origin === "agent"
				? paired
					? this.history.snapshot("agent").catch(() => null)
					: Promise.resolve(null)
				: undefined;
		const item = await this.save({ ...p, status: "accepted" });
		if (immediate && p.origin === "translator")
			snapshot = this.history.snapshot("translator").catch(() => null);
		for (const other of others) await this.refresh(other);
		return { item, snapshot };
	}
	private async review(p: Patch): Promise<Review> {
		if (p.status === "conflicted")
			return { outcome: "conflicted", item: { patch: p } };
		const { item, snapshot } = await this.commit(p, true).catch(
			async (error: unknown) => {
				if (!(error instanceof LeafError) || error.code !== "version_conflict")
					throw error;
				if (p.origin !== "agent" || !p.zh) throw error;
				const item = await this.save(conflict(p, "text_changed"));
				return { item, snapshot: undefined };
			},
		);
		if (!snapshot) return { outcome: "conflicted", item };
		const snapshotId = await snapshot;
		return snapshotId
			? { outcome: "accepted", item, snapshotId }
			: {
					outcome: "snapshot_failed",
					item,
					snapshotError: "修改已写入，对齐保存或历史快照失败，请检查项目状态",
				};
	}
}
