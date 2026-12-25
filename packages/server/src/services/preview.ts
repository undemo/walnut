import { randomUUID } from "node:crypto";
import type { NativePacket } from "@leaf/native";
import type { PreviewFrame } from "@leaf/protocol";
import type { Logger } from "pino";
import { texPaths } from "../workspace/blocks.ts";
import { Convergence, Revision } from "./convergence.ts";
import type { Engines, LiveSession } from "./engines.ts";
import { delivery, discard, Frames, failurePacket } from "./frames.ts";
import { IdleRecovery } from "./idle.ts";
import { type Inputs, PendingInputs } from "./inputs.ts";
import { LocationFrames } from "./location.ts";
import { PreviewCache } from "./preview-cache.ts";
import { Rebuild } from "./rebuild.ts";
import type { TexDocument } from "./tex/project.ts";
import { missing, type Notes } from "./tex/resolve.ts";

export class PreviewService {
	private cache: PreviewCache | undefined;
	private autosave: ReturnType<typeof setTimeout> | undefined;
	private restored = false;
	private savePending = false;
	private writing = Promise.resolve();
	private frames = new Frames();
	readonly locations: LocationFrames;
	private idle = new IdleRecovery();
	private rebuild = new Rebuild();
	private job: Revision | undefined;
	private session: Promise<LiveSession> | undefined;
	private readonly inputs: PendingInputs;
	readonly manuscript: Inputs;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private running = false;
	private pending = false;
	private closed = false;
	private fallback = false;
	private mode: "live" | "full" = "live";
	private scale = 1;
	private liveScale = 1;
	private clients = new Map<symbol, number>();
	private readonly full: Convergence;
	private readonly delay: number;
	private readonly openLive: () => Promise<LiveSession>;
	private readonly flush: () => void;
	private readonly log: Logger;
	private readonly started: ((revision: number) => void) | undefined;
	private readonly publish: (frame: PreviewFrame) => void;
	constructor(
		workspace: Inputs,
		engines: Engines,
		log: Logger,
		publish: (frame: PreviewFrame) => void,
		delay = 180,
		resources?: TexDocument,
		projectRoot = workspace.root,
		started?: (revision: number) => void,
	) {
		this.log = log;
		this.manuscript = workspace;
		this.started = started;
		if (resources) {
			this.cache = new PreviewCache(
				workspace,
				projectRoot,
				workspace.root !== projectRoot,
				() => resources.fontKey,
				log,
			);
			workspace.on("saved", () => {
				clearTimeout(this.autosave);
				this.autosave = setTimeout(() => void this.save(), 5000);
			});
		}
		this.flush = () => workspace.flush();
		this.openLive = () => {
			this.liveScale = this.scale;
			return engines.open(workspace.root, this.liveScale * 72);
		};
		this.publish = publish;
		this.delay = delay;
		this.locations = new LocationFrames(
			this.frames,
			() => this.live(),
			() => texPaths(workspace),
			publish,
			log,
		);
		this.full = new Convergence(
			{
				resources,
				active: (j) => this.active(j),
				replaced: (live) => this.locations.replace(live),
				prepare: (source, job) => void this.locations.prepare(source, job),
				scale: () => this.scale,
				flush: this.flush,
				...(this.cache ? { fingerprint: this.cache.key } : {}),
				session: () => this.live(),
				promoted: (scale) => this.promoted(scale),
				sealed: () => this.frames.sealed,
				emit: (...args) => this.emit(...args),
				failed: (...args) => this.failed(...args),
				fault: (...args) => this.fault(...args),
			},
			engines,
			workspace.root,
			log,
			delay,
		);
		this.inputs = new PendingInputs(workspace, () => this.schedule(true));
		this.schedule();
	}
	private promoted(scale: number) {
		this.liveScale = scale;
		this.locations.replace(true);
	}
	private live() {
		this.session ??= this.openLive().catch((err) => {
			this.session = undefined;
			throw err;
		});
		return this.session;
	}
	get busy() {
		const frame = this.current;
		return (
			this.running ||
			this.full.busy ||
			frame?.revision !== this.job?.id ||
			frame?.stage !== "converged" ||
			frame.syncState === "pending"
		);
	}
	remember(position: NonNullable<PreviewFrame["position"]>) {
		this.cache?.remember(position);
	}
	save() {
		if (this.closed) return this.writing;
		const job = this.job;
		const frame = this.current;
		if (
			job &&
			frame?.revision === job.id &&
			frame.stage === "converged" &&
			!this.frames.sealed &&
			frame.pages.length
		) {
			this.savePending = false;
			this.writing = this.writing.then(() => this.cache?.save(job, frame));
		} else this.savePending = true;
		return this.writing;
	}
	get current() {
		const frame = this.frames.current;
		return frame && this.cache?.position
			? { ...frame, position: this.cache.position }
			: frame;
	}
	/** Retained pages after a failed build are never a downloadable revision. */
	pdf(revision: number) {
		const frame = this.current;
		if (
			this.job?.id !== revision ||
			frame?.revision !== revision ||
			frame.stage !== "converged" ||
			this.frames.sealed ||
			!frame.pages.length
		)
			return;
		return this.job.readPdf?.();
	}
	render(hash: string, scale: number, signal?: AbortSignal) {
		return this.frames.render(hash, scale, signal);
	}
	setScale(client: symbol, scale: number | undefined) {
		if (scale === undefined) this.clients.delete(client);
		else this.clients.set(client, scale);
		if (!this.clients.size) return;
		const next = Math.max(1, ...this.clients.values());
		if (this.restored && !this.session) {
			// A cached PDF is already visible. Warm the editor at the first viewer's density.
			this.scale = next;
			void this.pump();
		} else if (next !== this.scale) {
			this.scale = next;
			this.schedule();
		}
	}
	setEngine(mode: "live" | "full") {
		if (mode === this.mode) return;
		this.mode = mode;
		this.rebuild.cancel();
		if (mode === "full" && this.session)
			this.session = this.session.then(async (s) => {
				await s.stop();
				return s;
			});
		this.schedule();
	}
	private active(job: Revision) {
		return !this.closed && job === this.job;
	}
	/** A new engine must reopen its TeX tree, even if no source text changed. */
	recompile() {
		if (this.closed) return;
		this.flush();
		this.rebuild.cancel();
		const previous = this.session;
		this.session = undefined;
		this.liveScale = 1;
		this.fallback = false;
		this.schedule();
		void previous
			?.then((s) => s.stop())
			.catch((err) => this.log.warn({ err }, "preview.stop"));
	}
	private sourceError(job: Revision, notes: Notes) {
		const miss = missing(notes);
		if (!miss) return true;
		job.liveMiss = miss;
		if (!this.full.busy) {
			clearTimeout(this.timer);
			void this.full.run(job, this.fallback);
		}
		return false;
	}
	private schedule(retain = false) {
		if (this.closed) return;
		clearTimeout(this.timer);
		this.idle.clear();
		this.job?.retire();
		this.savePending = false;
		this.full.cancel();
		const job = new Revision((this.job?.id ?? 0) + 1, retain);
		this.locations.begin(job, this.mode === "live" && !this.fallback, retain);
		this.job = job;
		this.frames.begin(job.id);
		this.pending = true;
		this.restored = false;
		const cache = job.id === 1 ? this.cache?.restore(job) : undefined;
		if (cache) {
			this.restored = true;
			this.locations.replace(false);
			const frame = this.frames.accept(
				cache.packet,
				"converged",
				{ engineMs: 0, queueMs: 0, totalMs: 0 },
				false,
				3,
			);
			if (frame && this.cache?.position) frame.position = this.cache.position;
			void this.locations.prepare(cache, job);
			return;
		}
		if (this.mode === "live") queueMicrotask(() => void this.pump());
		this.started?.(job.id);
		const fallback = this.mode === "full" || this.fallback;
		this.timer = setTimeout(
			() => void this.full.run(job, fallback),
			this.mode === "full" ? 0 : this.delay,
		);
	}
	private async pump() {
		if (this.running || this.closed || !this.pending || this.mode === "full")
			return;
		this.running = true;
		try {
			while (this.pending && !this.closed && this.mode === "live" && this.job) {
				this.pending = false;
				const job = this.job;
				try {
					await this.fast(await this.live(), job);
				} catch (err) {
					if (this.active(job)) this.fault(job, err);
				} finally {
					job.finished.resolve();
				}
			}
		} finally {
			this.running = false;
		}
	}
	private async fast(session: LiveSession, job: Revision) {
		if (!this.active(job)) return;
		const start = performance.now();
		await this.inputs.submit(session, job.id);
		await this.receive(session, job, start);
		if (
			this.active(job) &&
			!this.frames.sealed &&
			!this.fallback &&
			!this.restored &&
			this.scale !== this.liveScale
		) {
			await this.full.candidate(session, job, start, undefined, "live");
		}
	}
	private async receive(session: LiveSession, job: Revision, start: number) {
		while (this.active(job)) {
			const packet = await session.next(job.cancel);
			if (!packet) continue;
			const data = delivery.parse(packet.data);
			if (data.kind === "fault") {
				await this.recover(session, job, start, data.message);
				return;
			}
			if (data.kind === "cancelled") continue;
			if (this.active(job)) this.fallback = false;
			const sourceError =
				data.kind === "frame" &&
				data.frame.diagnostics.some((d) => d.severity === "error");
			if (
				this.active(job) &&
				(sourceError
					? this.sourceError(job, data.frame.diagnostics)
					: !this.fallback && this.scale === this.liveScale)
			)
				this.emit(job, start, "live", packet);
			else discard(packet);
			if (data.kind === "frame" && data.frame.revision === job.id) break;
		}
	}
	private async recover(
		session: LiveSession,
		job: Revision,
		start: number,
		reason: string,
	) {
		if (this.closed || this.mode === "full" || !this.job) return;
		this.fault(this.job, reason);
		const packet = await this.rebuild.finish(
			session,
			job.id,
			(page) => this.pending && page === this.inputs.visiblePage,
		);
		if (!packet) return;
		this.fallback = false;
		const data = delivery.parse(packet.data);
		if (
			this.active(job) &&
			data.kind === "frame" &&
			data.frame.diagnostics.some((d) => d.severity === "error") &&
			this.sourceError(job, data.frame.diagnostics)
		)
			this.emit(job, start, "live", packet);
		else discard(packet);
	}
	private async idleCheck(job: Revision, restart: boolean) {
		if (!this.active(job) || this.running || this.mode === "full") return true;
		this.running = true;
		try {
			const session = await this.live();
			if (!this.active(job)) return true;
			if (restart) {
				await session.restart(job.id);
				await this.receive(session, job, performance.now());
				return true;
			}
			const packet = await session.next();
			if (!packet) return true;
			const data = delivery.parse(packet.data);
			discard(packet);
			if (data.kind === "fault" && this.active(job)) {
				await this.recover(session, job, performance.now(), data.message);
			}
			return true;
		} catch (err) {
			if (this.active(job)) this.fault(job, err);
			return false;
		} finally {
			this.running = false;
			void this.pump();
		}
	}
	private fault(job: Revision, err: unknown) {
		if (this.fallback) return;
		this.log.warn({ err, revision: job.id }, "preview.fallback");
		this.fallback = true;
		this.locations.replace(false);
		clearTimeout(this.timer);
		void this.full.run(job, true);
	}
	private emit(
		job: Revision,
		start: number,
		stage: PreviewFrame["stage"],
		packet: NativePacket,
		fallback = false,
	) {
		const now = performance.now();
		const frame = this.frames.accept(
			packet,
			stage,
			{
				queueMs: start - job.accepted,
				engineMs: now - start,
				totalMs: now - job.accepted,
			},
			fallback,
			stage === "live" ? this.liveScale : this.scale,
			this.clients.size ? this.inputs.visiblePage : 0,
		);
		if (frame) {
			if (job.missingResource) frame.missingResource = true;
			frame.timings.totalMs = performance.now() - job.accepted;
			this.publish(frame);
			if (stage === "converged" && this.savePending) void this.save();
			this.locations.changes.published();
			if (stage === "converged" && this.mode === "live")
				this.idle.arm((restart) => this.idleCheck(job, restart));
			this.log.info(
				{ revision: job.id, seq: frame.seq, stage, ...frame.timings },
				"preview.frame",
			);
		}
	}
	private failed(job: Revision, start: number, err: unknown) {
		const traceId = randomUUID();
		this.log.error({ err, traceId }, "preview.failed");
		this.emit(job, start, "converged", failurePacket(job.id, traceId));
	}
	async close() {
		this.closed = true;
		clearTimeout(this.autosave);
		this.rebuild.cancel();
		this.idle.clear();
		clearTimeout(this.timer);
		await this.writing;
		this.job?.retire();
		this.full.cancel();
		this.locations.close();
		this.frames.close();
		return this.session
			?.then((s) => s.stop())
			.catch((err) => this.log.warn({ err }, "preview.stop"));
	}
}
