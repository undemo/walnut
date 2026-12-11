import { randomUUID } from "node:crypto";
import { Cancellation, type NativeFullBuild } from "@leaf/native";
import { frame, type PreviewFrame } from "@leaf/protocol";
import type { Logger } from "pino";
import type { Workspace } from "../workspace/workspace.ts";

// P1 schedules FullBuild alone. Revisit this delay when P2 adds two-stage scheduling.
const FULL_BUILD_DEBOUNCE_MS = 350;

/** Debounce full builds and publish only the most recent requested revision. */
export class PreviewService {
	current: PreviewFrame | null = null;
	private lastBuild: PreviewFrame | null = null;
	private timer: ReturnType<typeof setTimeout> | undefined;
	private active: AbortController | undefined;
	private workspace: Workspace;
	private engine: InstanceType<typeof NativeFullBuild>;
	private log: Logger;
	private publish: (value: PreviewFrame) => void;
	constructor(
		workspace: Workspace,
		engine: InstanceType<typeof NativeFullBuild>,
		log: Logger,
		publish: (value: PreviewFrame) => void,
	) {
		this.workspace = workspace;
		this.engine = engine;
		this.log = log;
		this.publish = publish;
		workspace.on("change", () => this.schedule(FULL_BUILD_DEBOUNCE_MS));
		workspace.on("files", () => this.schedule(FULL_BUILD_DEBOUNCE_MS));
		this.schedule(0);
	}
	private schedule(delay: number) {
		this.close();
		const controller = new AbortController();
		this.active = controller;
		const queued = performance.now();
		this.timer = setTimeout(
			() => void this.compile(controller.signal, queued),
			delay,
		);
	}
	private async compile(signal: AbortSignal, queued: number) {
		const start = performance.now(),
			traceId = randomUUID(),
			token = new Cancellation();
		try {
			this.workspace.flush();
			if (signal.aborted) return;
			signal.addEventListener("abort", () => token.cancel(), { once: true });
			const value = frame.parse(await this.engine.update(token));
			// A build can commit just before its cancellation reaches the JS thread.
			// Its page list identifies the hashes still available for error frames.
			if (this.lastBuild && value.revision <= this.lastBuild.revision) return;
			this.lastBuild = value;
			if (signal.aborted) return;
			this.publishFrame(value);
			this.log.info(
				{
					traceId,
					debounceMs: start - queued,
					engineMs: performance.now() - start,
					revision: this.current?.revision,
				},
				"preview.frame",
			);
		} catch (err) {
			if (signal.aborted) return;
			this.log.error({ traceId, err }, "preview failed");
			this.failed(traceId);
		}
	}
	private failed(traceId: string) {
		const message = `预览失败 (${traceId})`;
		this.publishFrame({
			revision: 0,
			pages: this.lastBuild?.pages ?? [],
			diagnostics: [
				{
					path: this.workspace.mainFile,
					line: 1,
					severity: "error",
					message,
					raw: message,
				},
			],
		});
	}
	private publishFrame(value: PreviewFrame) {
		this.current = { ...value, revision: (this.current?.revision ?? 0) + 1 };
		this.publish(this.current);
	}
	render(hash: string, scale: number) {
		return this.engine.render(hash, scale);
	}
	close() {
		this.active?.abort();
		clearTimeout(this.timer);
	}
}
