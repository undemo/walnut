import {
	Cancellation,
	type NativeFrozen,
	type NativePacket,
} from "@leaf/native";
import type { PreviewFrame } from "@leaf/protocol";
import type { Logger } from "pino";
import type { Candidate, Engines, FullResult, LiveSession } from "./engines.ts";
import { delivery, discard } from "./frames.ts";
import type { TexDocument } from "./tex/project.ts";
import { type Miss, missing } from "./tex/resolve.ts";

export class Revision {
	declare liveMiss?: Miss;
	missingResource = false;
	readPdf: FullResult["readPdf"];
	readSync: FullResult["readSync"];
	fingerprint?: string;
	readonly accepted = performance.now();
	readonly cancel = new Cancellation();
	readonly finished = Promise.withResolvers<void>();
	readonly id: number;
	readonly edited: boolean;
	constructor(id: number, edited = false) {
		this.edited = edited;
		this.id = id;
	}
	retire() {
		this.cancel.cancel();
		this.finished.resolve();
	}
}

export interface Context {
	resources: TexDocument | undefined;
	replaced(live: boolean): void;
	prepare(source: Pick<NativeFrozen, "prepare"> | null, job: Revision): void;
	active(job: Revision): boolean;
	scale(): number;
	flush(): void;
	fingerprint?(): string;
	session(): Promise<LiveSession>;
	promoted(scale: number): void;
	sealed(): boolean;
	emit(
		job: Revision,
		start: number,
		stage: PreviewFrame["stage"],
		packet: NativePacket,
		fallback?: boolean,
	): void;
	failed(job: Revision, start: number, error: unknown): void;
	fault(job: Revision, err: unknown): void;
}

/** Each full attempt owns its token, including a fallback that supersedes a run of the same revision. */
export class Convergence {
	private token: InstanceType<typeof Cancellation> | undefined;
	private discardFrozen: (() => void) | undefined;
	private readonly ctx: Context;
	private readonly delay: number;
	private readonly engines: Engines;
	private readonly root: string;
	private readonly log: Logger;
	constructor(
		ctx: Context,
		engines: Engines,
		root: string,
		log: Logger,
		delay: number,
	) {
		this.delay = delay;
		this.ctx = ctx;
		this.engines = engines;
		this.root = root;
		this.log = log;
	}
	get busy() {
		return !!this.token;
	}
	cancel() {
		this.discardFrozen?.();
		this.discardFrozen = undefined;
		this.token?.cancel();
		this.token = undefined;
	}
	async run(job: Revision, fallback: boolean) {
		if (!this.ctx.active(job)) return false;
		this.cancel();
		const token = new Cancellation();
		this.token = token;
		const current = () => this.token === token && this.ctx.active(job);
		const start = performance.now();
		try {
			this.ctx.flush();
			if (!current()) return false;
			if (this.ctx.fingerprint) job.fingerprint = this.ctx.fingerprint();
			this.log.info({ revision: job.id, fallback }, "preview.full.start");
			const build = await this.engines.build(
				this.root,
				job.id,
				this.ctx.scale() * 72,
				fallback,
				token,
			);
			if (!current()) return false;
			this.log.info(
				{
					revision: job.id,
					stats: build.stats,
					compilerMs: performance.now() - start,
				},
				"preview.full.end",
			);
			await this.finish(job, start, build, fallback, token, current);
			return current();
		} catch (err) {
			if (current()) this.ctx.failed(job, start, err);
			return false;
		} finally {
			if (!current())
				this.log.info({ revision: job.id }, "preview.full.cancelled");
			if (this.token === token) this.token = undefined;
		}
	}
	private async finish(
		job: Revision,
		start: number,
		build: FullResult,
		fallback: boolean,
		token: InstanceType<typeof Cancellation>,
		current: () => boolean,
	) {
		if (!fallback) await job.finished.promise;
		if (!current()) return;
		job.readPdf = build.readPdf?.bind(build);
		job.readSync = build.readSync?.bind(build);
		const packet = build.frame(),
			data = delivery.parse(packet.data),
			inputs = build.inputs;
		if (inputs !== undefined && data.kind === "frame" && this.ctx.resources) {
			try {
				await this.ctx.resources.compiled(
					inputs,
					data.frame.diagnostics,
					job.liveMiss,
					current,
				);
				job.missingResource = !inputs && !!this.ctx.resources.issue;
			} catch (err) {
				this.log.warn({ err }, "tex.resolve");
			}
			if (!current()) {
				discard(packet);
				return;
			}
			if (inputs && job.liveMiss && !fallback) {
				discard(packet);
				this.ctx.fault(job, job.liveMiss);
				return;
			}
		}
		if (
			fallback ||
			this.ctx.sealed() ||
			(data.kind === "frame" &&
				data.frame.diagnostics.some((d) => d.severity === "error"))
		) {
			if (fallback) this.ctx.replaced(false);
			this.ctx.emit(job, start, "converged", packet, fallback);
			if (fallback && !this.ctx.sealed() && build.prepare)
				this.ctx.prepare({ prepare: build.prepare.bind(build) }, job);
		} else {
			discard(packet);
			try {
				await this.candidate(
					await this.ctx.session(),
					job,
					start,
					build,
					"converged",
					token,
					current,
					data.kind === "frame" ? data.frame.diagnostics : [],
				);
			} catch (err) {
				if (current()) this.ctx.fault(job, err);
			}
		}
	}
	private freeze(next: Candidate, stage: PreviewFrame["stage"]) {
		if (stage !== "converged") return null;
		try {
			return next.freeze?.() ?? null;
		} catch (err) {
			this.log.warn({ err }, "sync.freeze");
			return null;
		}
	}
	private prepare(source: NativeFrozen | null, job: Revision) {
		if (!job.edited || !source) {
			this.ctx.prepare(source, job);
			return;
		}
		const timer = setTimeout(() => {
			this.discardFrozen = undefined;
			this.ctx.prepare(source, job);
		}, this.delay);
		this.discardFrozen = () => {
			clearTimeout(timer);
			source?.close();
		};
	}
	async candidate(
		session: LiveSession,
		job: Revision,
		start: number,
		build: FullResult | undefined,
		stage: PreviewFrame["stage"],
		token = job.cancel,
		current = () => this.ctx.active(job),
		notes: PreviewFrame["diagnostics"] = [],
	) {
		const scale = this.ctx.scale();
		const began = performance.now();
		const next = await session.candidate(job.id, scale * 72, build);
		try {
			if (!current()) return;
			const packet = await next.compile(token);
			if (!current()) {
				discard(packet);
				return;
			}
			const frozen = this.freeze(next, stage);
			if (promote(session, next, packet, notes)) this.ctx.promoted(scale);
			else {
				const data = delivery.parse(packet.data);
				const miss = data.kind === "frame" && missing(data.frame.diagnostics);
				if (miss) {
					frozen?.close();
					discard(packet);
					job.liveMiss = miss;
					if (build) this.ctx.fault(job, miss);
					return;
				}
			}
			this.ctx.emit(job, start, stage, packet);
			if (stage === "converged" && next.freeze && !this.ctx.sealed())
				this.prepare(frozen, job);
			this.log.info(
				{
					revision: job.id,
					stage,
					dpi: scale * 72,
					candidateMs: performance.now() - began,
				},
				"preview.candidate.end",
			);
		} finally {
			await next.close();
		}
	}
}

function promote(
	session: LiveSession,
	next: Candidate,
	packet: NativePacket,
	notes: PreviewFrame["diagnostics"],
) {
	const data = delivery.parse(packet.data);
	if (data.kind !== "frame") throw Error("候选会话未返回终帧");
	if (notes.length) {
		data.frame.diagnostics.push(...notes);
		packet.data = data;
	}
	if (data.frame.diagnostics.some((d) => d.severity === "error")) return false;
	try {
		session.promote(next);
		return true;
	} catch (err) {
		discard(packet);
		throw err;
	}
}
