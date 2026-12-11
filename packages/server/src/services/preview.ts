import { randomUUID } from "node:crypto";
import type { NativePacket } from "@leaf/native";
import type { PreviewFrame } from "@leaf/protocol";
import type { Logger } from "pino";
import { Convergence, Revision } from "./convergence.ts";
import type { Engines, LiveSession } from "./engines.ts";
import { delivery, discard, Frames, failurePacket } from "./frames.ts";
import { IdleRecovery } from "./idle.ts";
import { type Inputs, PendingInputs } from "./inputs.ts";
import { Rebuild } from "./rebuild.ts";

const SETTLE_MS = 180;

export class PreviewService {
	private frames = new Frames();
	private idle = new IdleRecovery();
	private rebuild = new Rebuild();
	private job: Revision | undefined;
	private session: Promise<LiveSession> | undefined;
	private readonly inputs: PendingInputs;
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
	private readonly engines: Engines;
	private readonly workspace: Inputs;
	private readonly delay: number;
	private readonly log: Logger;
	private readonly publish: (frame: PreviewFrame) => void;
	constructor(
		workspace: Inputs,
		engines: Engines,
		log: Logger,
		publish: (frame: PreviewFrame) => void,
		delay = SETTLE_MS,
	) {
		this.workspace = workspace;
		this.engines = engines;
		this.log = log;
		this.publish = publish;
		this.delay = delay;
		this.full = new Convergence(
			{
				active: (j) => this.active(j),
				scale: () => this.scale,
				flush: () => workspace.flush(),
				session: () => this.live(),
				promoted: (scale) => {
					this.liveScale = scale;
				},
				sealed: () => this.frames.sealed,
				emit: (...args) => this.emit(...args),
				failed: (...args) => this.failed(...args),
				fault: (...args) => this.fault(...args),
			},
			engines,
			workspace.root,
			log,
		);
		this.inputs = new PendingInputs(workspace, () => this.schedule());
		this.schedule();
	}
	private live() {
		this.session ??= this.engines.open(this.workspace.root, 72).catch((err) => {
			this.session = undefined;
			throw err;
		});
		return this.session;
	}
	get current() {
		return this.frames.current;
	}
	render(hash: string, scale: number) {
		return this.frames.render(hash, scale);
	}
	setScale(client: symbol, scale: number | undefined) {
		if (scale === undefined) this.clients.delete(client);
		else this.clients.set(client, scale);
		const next = Math.max(1, ...this.clients.values());
		if (next !== this.scale) {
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
	private schedule() {
		if (this.closed) return;
		clearTimeout(this.timer);
		this.idle.clear();
		this.job?.retire();
		this.full.cancel();
		const job = new Revision((this.job?.id ?? 0) + 1);
		this.job = job;
		this.frames.begin(job.id);
		this.pending = true;
		if (this.mode === "live") queueMicrotask(() => void this.pump());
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
				(sourceError || (!this.fallback && this.scale === this.liveScale))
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
			data.frame.diagnostics.some((d) => d.severity === "error")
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
		);
		if (frame) {
			frame.timings.totalMs = performance.now() - job.accepted;
			this.publish(frame);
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
	close() {
		this.closed = true;
		this.rebuild.cancel();
		this.idle.clear();
		clearTimeout(this.timer);
		this.job?.retire();
		this.full.cancel();
		this.frames.close();
		return this.session
			?.then((s) => s.stop())
			.catch((err) => this.log.warn({ err }, "preview.stop"));
	}
}
