import { randomUUID } from "node:crypto";
import { Agent } from "@earendil-works/pi-agent-core";
import {
	type Api,
	clampThinkingLevel,
	type ImageContent,
	type Message,
	type Model,
	type Models,
	ModelsError,
} from "@earendil-works/pi-ai";
import {
	type AgentEvent,
	appendEvent,
	LeafError,
	type Patch,
	type Payload,
	type Question,
	type Run,
	runId,
	type Session,
	sessionId,
} from "@leaf/protocol";
import type {
	AttachedFile,
	SelectionTarget,
	WorkspacePort,
} from "@leaf/workspace-port";
import {
	compactionCut,
	summaryMessage,
	summaryPrompt,
	systemPrompt,
	transcript,
	userPrompt,
} from "./context.ts";
import { EventMapper, replay } from "./events.ts";
import { questionImages, turnHistory } from "./history.ts";
import { type Entry, Journal } from "./journal.ts";
import { availableModel } from "./models.ts";
import { paperTools } from "./tools.ts";

type Publish = (notice: Payload<"agent.event">) => void;
type Runtime = {
	models: Models;
	publish: Publish;
	recordQuota?: (provider: string, headers: Record<string, string>) => void;
};

const toolLimit = 12;

/** Allow one report without tools once a question has spent its budget. */
function toolBudget(): Pick<
	Agent,
	"beforeToolCall" | "finishTurn" | "transformContext"
> {
	let calls = 0,
		batch = 0;
	return {
		beforeToolCall: async () => {
			batch++;
			return calls + batch > toolLimit
				? { block: true, reason: "请先汇报进展并询问用户" }
				: undefined;
		},
		finishTurn: ({ toolResults }) => {
			if (calls >= toolLimit) return { action: "end" };
			calls += toolResults.length;
			batch = 0;
		},
		transformContext: async (messages) => {
			if (calls < toolLimit) return messages;
			const [system, ...rest] = messages;
			if (system?.role !== "system") return messages;
			return [
				{ ...system, toolsAdded: [] },
				...rest,
				{
					role: "user",
					timestamp: Date.now(),
					content:
						"本轮工具调用已达上限。请先汇报已发现的内容和未完成事项，并询问用户是否继续。",
				},
			];
		},
	};
}
function interrupted(): AgentEvent[] {
	return [
		{ type: "error", code: "interrupted", message: "服务重启，生成已中断" },
		new EventMapper().end("error"),
	];
}

/** Per-session run lifecycle. pi owns model and tool execution. */
export class AgentSession {
	private readonly journal: Journal;
	private readonly runtime: Runtime;
	private readonly messages: Message[] = [];
	private readonly runs: Run[] = [];
	private seq = 0;
	private busy = false;
	private active: Agent | undefined;
	private stopped?: Run["runId"];
	private pending = Promise.resolve();
	private readonly proposals = new Map<Patch["id"], Patch>();
	get patches(): ReadonlyMap<Patch["id"], Patch> {
		return this.proposals;
	}

	private constructor(journal: Journal, runtime: Runtime) {
		this.journal = journal;
		this.runtime = runtime;
	}
	static async create(
		root: string,
		model: Session["model"],
		runtime: Runtime,
		instructions?: string,
		thinking: Session["thinking"] = "off",
	) {
		await availableModel(runtime.models, model);
		const header = {
			id: sessionId.parse(randomUUID()),
			createdAt: Date.now(),
			running: false,
			model,
			instructions,
			thinking,
		};
		return new AgentSession(await Journal.create(root, header), runtime);
	}
	static async load(root: string, runtime: Runtime) {
		return (await Journal.load(root)).map(({ journal, entries }) => {
			const session = new AgentSession(journal, runtime);
			session.restore(entries);
			return session;
		});
	}
	private restore(entries: Entry[]) {
		let current: Run | undefined;
		const messages: Message[] = [];
		const finish = (events: AgentEvent[]) => {
			const start = current?.events[0];
			if (!current || start?.type !== "start") return;
			current.events.push(...events);
			const end = events.at(-1);
			this.messages.push(
				...turnHistory(
					start.question,
					messages,
					end?.type === "end" && end.reason === "completed",
				),
			);
			current = undefined;
		};
		for (const item of entries) {
			if (item.type === "compact") {
				const cut = this.messages.length - item.keep;
				this.messages.splice(0, cut, summaryMessage(item.summary));
			} else if (item.type === "config") {
				this.journal.session.model = item.model;
				this.journal.session.thinking = item.thinking;
			} else if (item.type === "patch") {
				if (item.patch.sessionId !== this.session.id)
					throw new LeafError("session_io", "补丁会话不符");
				this.proposals.set(item.patch.id, item.patch);
			} else if (item.type === "start") {
				if (current) finish(interrupted());
				current = {
					runId: item.runId,
					events: [{ type: "start", question: item.question }],
				};
				this.runs.push(current);
				messages.length = 0;
			} else if (current && item.type === "message") {
				messages.push(item.message);
				for (const event of replay(item.message))
					current.events = appendEvent(current.events, event);
			} else if (current && item.type === "finish") {
				finish(item.events);
			}
		}
		if (current) finish(interrupted());
	}
	get session(): Session {
		return { ...this.journal.session, running: this.busy };
	}
	snapshot() {
		return { session: this.session, seq: this.seq, runs: this.runs };
	}

	async record(patch: Patch) {
		if (patch.sessionId !== this.session.id)
			throw new LeafError("session_io", "补丁会话不符");
		await this.journal.append({ type: "patch", patch });
		this.proposals.set(patch.id, patch);
	}
	private reserve() {
		if (this.busy) throw new LeafError("session_busy", "会话忙，请稍后重试");
		this.busy = true;
	}
	async configure(model: Session["model"], thinking: Session["thinking"]) {
		this.reserve();
		try {
			await availableModel(this.runtime.models, model);
			await this.journal.append({ type: "config", model, thinking });
			Object.assign(this.journal.session, { model, thinking });
		} finally {
			this.busy = false;
		}
	}
	storeImage(data: string) {
		return this.journal.storeImage(data);
	}
	image(id: string) {
		return this.journal.image(id);
	}
	async prompt(
		text: string,
		selections: SelectionTarget[],
		port: WorkspacePort,
		files: AttachedFile[] = [],
		images?: Question["images"],
	) {
		this.reserve();
		try {
			const { models } = this.runtime;
			const { id } = this.session;
			const model = await availableModel(models, this.session.model);
			const vision = model.input.includes("image");
			if (images?.length && !vision)
				throw new LeafError(
					"model_unavailable",
					"当前模型不支持图片，请切换模型",
				);

			await models.getAuth(model).catch((error: unknown) => {
				if (
					error instanceof ModelsError &&
					(error.code === "oauth" || error.code === "auth")
				)
					throw new LeafError(
						"model_unavailable",
						"账号登录已失效，请在 设置 → Agent 重新登录",
					);
				throw error;
			});
			// Built after any compaction: pi derives the leading system message from initial state.
			const create = async () =>
				new Agent({
					...toolBudget(),
					initialState: {
						model,
						thinkingLevel: clampThinkingLevel(model, this.session.thinking),
						systemPrompt: this.journal.instructions
							? `${systemPrompt}\n\n${this.journal.instructions}`
							: systemPrompt,
						tools: paperTools(port, selections, vision),
						messages: await this.journal.expand(this.messages, vision),
					},
					streamFn: (m, c, o) =>
						models.streamSimple(m, c, {
							...o,
							cacheRetention: "short",
							// pi defaults Codex to low verbosity; the API path needs it explicitly.
							...(m.provider === "openai" && {
								onPayload: (payload) =>
									Object.assign({}, payload, { text: { verbosity: "low" } }),
							}),
							...(m.provider === "openai-codex" && {
								transport: "sse",
								onResponse: ({ status, headers }) => {
									if (status === 200)
										this.runtime.recordQuota?.(m.provider, headers);
								},
							}),
						}),
					sessionId: id,
					toolExecution: "sequential",
				});
			const { question, input } = userPrompt(
				text,
				selections,
				files,
				port.pdf && { page: port.pdf.page, translated: port.pdf.translated },
				images,
			);
			const pictures = await Promise.all(
				questionImages(question).map(async (image) => ({
					...image,
					data: await this.image(image.data),
				})),
			);
			const run: Run = { runId: runId.parse(randomUUID()), events: [] };
			await this.journal.append({ type: "start", runId: run.runId, question });
			this.runs.push(run);
			this.emit(run, { type: "start", question });
			this.pending = this.generate(
				create,
				model,
				run,
				input,
				question,
				pictures,
			);
			return run.runId;
		} catch (e) {
			this.busy = false;
			throw e;
		}
	}
	private emit(run: Run, event: AgentEvent) {
		run.events = appendEvent(run.events, event);
		this.runtime.publish({
			sessionId: this.session.id,
			runId: run.runId,
			seq: ++this.seq,
			event,
		});
	}
	/** Summarize old turns once past the threshold; the prefix stays stable until the next one. */
	private async compact(model: Model<Api>, cut: number, mapper: EventMapper) {
		const result = await this.runtime.models.completeSimple(model, {
			systemPrompt: summaryPrompt,
			messages: [
				{
					role: "user",
					content: transcript(this.messages.slice(0, cut)),
					timestamp: Date.now(),
				},
			],
		});
		if (result.stopReason !== "stop")
			throw new Error(result.errorMessage || result.stopReason);
		mapper.add(result.usage);
		const summary = result.content
			.map((c) => (c.type === "text" ? c.text : ""))
			.join("");
		const keep = this.messages.length - cut;
		await this.journal.append({ type: "compact", summary, keep });
		this.messages.splice(0, cut, summaryMessage(summary));
	}
	private async generate(
		create: () => Promise<Agent>,
		model: Model<Api>,
		run: Run,
		input: string,
		question: Question,
		pictures: ImageContent[],
	) {
		const mapper = new EventMapper();
		const messages: Message[] = [];
		const emit = (e: AgentEvent) => this.emit(run, e);
		try {
			const cut = compactionCut(this.messages);
			if (cut !== undefined) await this.compact(model, cut, mapper);
			const agent = await create();
			this.active = agent;
			const unsubscribe = agent.subscribe((e) =>
				mapper.handle(e, emit, async (m) => {
					messages.push(await this.journal.save(m, question));
				}),
			);
			try {
				if (this.stopped !== run.runId) await agent.prompt(input, pictures);
			} finally {
				unsubscribe();
			}
		} catch {
			mapper.reason = "error";
		}
		if (this.stopped === run.runId) mapper.reason = "aborted";
		const events: AgentEvent[] = [];
		if (mapper.reason === "error")
			events.push({
				type: "error",
				code: "model_error",
				message: "模型生成失败或超出限制",
			});
		events.push(mapper.end());
		try {
			await this.journal.append({ type: "finish", events });
			this.messages.push(
				...turnHistory(question, messages, mapper.reason === "completed"),
			);
		} catch {
			events.length = 0;
			events.push(
				{ type: "error", code: "session_io", message: "会话未保存" },
				mapper.end("error"),
			);
		}
		this.active = undefined;
		this.busy = false;
		for (const e of events) emit(e);
	}
	abort(id: Run["runId"]) {
		if (this.busy && this.runs.at(-1)?.runId === id) {
			this.stopped = id;
			this.active?.abort();
		}
	}
	async waitForIdle() {
		await this.active?.waitForIdle();
		await this.pending;
	}
}
