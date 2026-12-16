import {
	AgentSession,
	completeTranslation,
	type environmentModels,
	listModels,
	translator,
} from "@leaf/agent";
import { modelReason } from "@leaf/bilingual";
import {
	LeafError,
	type Notice,
	type Params,
	type Payload,
	type Session,
} from "@leaf/protocol";
import type { Logger } from "pino";
import type { Workspace } from "../workspace/workspace.ts";
import type { AccountsService } from "./accounts.ts";
import { AgentFiles } from "./agentFiles.ts";
import { pdfPage } from "./agentPage.ts";
import { attachments, sourceBlocks } from "./agentSource.ts";
import type { HistoryService } from "./history.ts";
import { PatchService } from "./patch.ts";
import type { PreviewService } from "./preview.ts";

export type Catalog = Awaited<ReturnType<typeof environmentModels>>;
type Broadcast = <K extends Notice>(method: K, params: Payload<K>) => void;

/** One agent registry per project. */
export class AgentService {
	private readonly sessions = new Map<Session["id"], AgentSession>();
	readonly patches: PatchService;
	readonly accounts: AccountsService;
	private readonly ws: Workspace;
	private readonly preview: PreviewService;
	private readonly broadcast: Broadcast;
	private readonly catalog: Catalog;
	private runtime:
		| Promise<Parameters<typeof AgentSession.create>[2]>
		| undefined;
	constructor(
		ws: Workspace,
		preview: PreviewService,
		history: HistoryService,
		broadcast: Broadcast,
		models: Catalog,
		accounts: AccountsService,
	) {
		this.ws = ws;
		this.preview = preview;
		this.broadcast = broadcast;
		this.catalog = models;
		this.accounts = accounts;
		this.patches = new PatchService(ws, this.sessions, history, (item) =>
			broadcast("patch.changed", { item }),
		);
	}
	private publish = (notice: Payload<"agent.event">) => {
		this.broadcast("agent.event", notice);
		if (notice.event.type === "start" || notice.event.type === "end") {
			const { session } = this.get(notice.sessionId);
			this.broadcast("agent.sessionChanged", { session });
		}
	};
	private async load() {
		const runtime = {
			models: this.catalog,
			publish: this.publish,
			recordQuota: this.accounts.recordQuota,
		};
		for (const item of await AgentSession.load(this.ws.root, runtime))
			this.sessions.set(item.session.id, item);
		return runtime;
	}
	async ready() {
		this.runtime ??= this.load();
		return this.runtime;
	}
	get(id: Session["id"]) {
		const session = this.sessions.get(id);
		if (!session) throw new LeafError("session_not_found", "会话不存在");
		return session;
	}
	async translate(
		system: string,
		user: string,
		signal: AbortSignal,
		log: Logger,
	) {
		const start = performance.now();
		const { text, usage } = await completeTranslation(
			this.catalog,
			system,
			user,
			signal,
		).catch((error: unknown) => {
			if (!signal.aborted)
				log.warn(
					{ reason: modelReason(error), ms: performance.now() - start },
					"translator.request",
				);
			throw error;
		});
		log.info(
			{
				inputLength: system.length + user.length,
				outputLength: text.length,
				usage,
				ms: performance.now() - start,
			},
			"translator.request",
		);
		return text;
	}
	async translatorAvailable() {
		return (await this.catalog.getAvailable(translator.provider)).some(
			(m) => m.id === translator.id,
		);
	}
	async models() {
		return { models: await listModels(this.catalog) };
	}
	list() {
		const sessions = [...this.sessions.values()]
			.map((s) => s.session)
			.sort((a, b) => b.createdAt - a.createdAt);
		return { sessions };
	}
	async create({
		model,
		instructions,
		thinking,
	}: Params<"agent.createSession">) {
		const item = await AgentSession.create(
			this.ws.root,
			model,
			await this.ready(),
			instructions,
			thinking,
		);
		this.sessions.set(item.session.id, item);
		return this.changed(item);
	}
	async configure({ sessionId, model, thinking }: Params<"agent.configure">) {
		const item = this.get(sessionId);
		await item.configure(model, thinking);
		return this.changed(item);
	}
	private changed(item: AgentSession) {
		const { session } = item;
		this.broadcast("agent.sessionChanged", { session });
		return { session };
	}
	async prompt(
		{ sessionId, text, anchors, files, images, page }: Params<"agent.prompt">,
		preview: PreviewService,
	) {
		const session = this.get(sessionId);
		const access = new AgentFiles(this.ws);
		const attached = await access.attach(files, anchors.length);
		const targets = await attachments(
			this.ws,
			anchors,
			this.patches.bilingual,
			attached,
		);
		const translated = preview !== this.preview;
		const runId = await session.prompt(
			text,
			targets,
			{
				files: access,
				blocks: (signal) =>
					sourceBlocks(this.ws, signal, this.patches.bilingual),
				current: () => preview.current,
				pdf: {
					page: page ?? preview.current?.position?.page ?? 1,
					translated,
					view: (n, image, signal) =>
						pdfPage(
							this.ws,
							preview,
							translated,
							this.patches.bilingual,
							n,
							image,
							signal,
						),
				},
				propose: this.patches.propose(sessionId),
			},
			attached,
			images,
		);
		return { runId };
	}
	abort({ sessionId, runId }: Params<"agent.abort">) {
		this.get(sessionId).abort(runId);
		return {};
	}
	get busy() {
		return [...this.sessions.values()].some((s) => s.session.running);
	}
	async close() {
		await Promise.all(
			[...this.sessions.values()].map(async (item) => {
				const last = item.snapshot().runs.at(-1);
				if (last) item.abort(last.runId);
				await item.waitForIdle();
			}),
		);
		await this.patches.close();
	}
}
