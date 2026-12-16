import {
	appendEvent,
	chatImageLimit,
	type Patch,
	type PatchView,
	type Payload,
	type Result,
	type RpcClient,
	type Run,
	type Session,
} from "@leaf/protocol";
import { createStore } from "zustand/vanilla";
import { type DraftImage, prepareImage, tags } from "./agent-images.ts";
import { AgentSelections } from "./agent-selections.ts";
import type { WorkspaceView } from "./store.ts";

export type Model = Result<"agent.listModels">["models"][number];
export type Choice = { model: Model; thinking: Session["thinking"] };
export const modelKey = (model: Session["model"]) =>
	`${model.provider}/${model.id}`;
type Id = Session["id"];
type State = {
	active: boolean;
	sessions: Session[];
	models: Model[];
	id: Id | null;
	runs: Run[];
	items: PatchView[];

	draft: string;
	images: DraftImage[];
	processing: boolean;
	error: string;
	busy: boolean;
	loading: boolean;
};

function updateRun(runs: Run[], { event, runId }: Payload<"agent.event">) {
	const last = runs.at(-1);
	if (last?.runId !== runId) return [...runs, { runId, events: [event] }];
	return [
		...runs.slice(0, -1),
		{ runId, events: appendEvent(last.events, event) },
	];
}

/** Mirror one selected session, independent of the editor and preview render cycles. */
export class AgentView {
	readonly state = createStore<State>(() => ({
		active: false,
		sessions: [],
		models: [],
		id: null,
		runs: [],
		items: [],

		draft: "",
		images: [],
		processing: false,
		error: "",
		busy: false,
		loading: false,
	}));
	private readonly rpc: RpcClient;
	readonly ws: WorkspaceView;
	readonly selections: AgentSelections;
	private seq = 0;
	private request = 0;
	private pending: Payload<"agent.event">[] | undefined;
	constructor(ws: WorkspaceView) {
		this.ws = ws;
		this.selections = new AgentSelections(ws.rpc);
		this.rpc = ws.rpc;
		this.rpc.on("agent.sessionChanged", ({ session }) =>
			this.state.setState((s) => ({
				sessions: [
					session,
					...s.sessions.filter((v) => v.id !== session.id),
				].sort((a, b) => b.createdAt - a.createdAt),
			})),
		);
		this.rpc.on("patch.changed", ({ item }) => {
			const { items, id } = this.state.getState();
			if (item.patch.sessionId !== id) return;
			const index = items.findIndex((i) => i.patch.id === item.patch.id);
			this.state.setState({
				items: index < 0 ? [...items, item] : items.with(index, item),
			});
		});
		this.rpc.on("agent.event", this.event);
	}
	private event = (notice: Payload<"agent.event">) => {
		const { id, runs } = this.state.getState();
		if (notice.sessionId !== id) return;
		if (this.pending) {
			this.pending.push(notice);
			return;
		}
		if (notice.seq <= this.seq) return;
		this.seq = notice.seq;
		this.state.setState({ runs: updateRun(runs, notice) });
	};
	private fail = (err: unknown) =>
		this.state.setState({
			error: err instanceof Error ? err.message : String(err),
			active: true,
		});
	private async action(fn: () => Promise<void>) {
		this.state.setState({ busy: true, error: "" });
		try {
			await fn();
		} catch (e) {
			this.fail(e);
		} finally {
			this.state.setState({ busy: false });
		}
	}
	show(active: boolean) {
		if (this.state.getState().active === active) return;
		this.state.setState({ active });
		if (!active) return;
		void this.refresh().catch(this.fail);
	}
	async list() {
		try {
			const { sessions } = await this.rpc.call("agent.listSessions", {});
			this.state.setState({ sessions });
		} catch (e) {
			this.ws.fault(e);
		}
	}
	private async refresh() {
		const [{ models }] = await Promise.all([
			this.rpc.call("agent.listModels", {}),
			this.list(),
		]);
		this.state.setState({ models });
		const { sessions } = this.state.getState();
		const selected = this.state.getState().id ?? sessions[0]?.id;
		if (selected && selected !== this.state.getState().id)
			await this.load(selected);
		else if (selected) await this.reloadPatches(selected);
	}
	private async load(sessionId: Id) {
		const ticket = ++this.request;
		this.pending = [];
		this.state.setState({
			id: sessionId,
			runs: [],
			items: [],
			loading: true,
			error: "",
		});
		try {
			const { runs, seq } = await this.rpc.call("agent.getSession", {
				sessionId,
			});
			if (ticket !== this.request) return;
			this.seq = seq;
			this.state.setState({ runs });
			const pending = this.pending;
			this.pending = undefined;
			for (const e of pending) this.event(e);
			await this.reloadPatches(sessionId);
		} finally {
			if (ticket === this.request) {
				this.pending = undefined;
				this.state.setState({ loading: false });
			}
		}
	}
	private async reloadPatches(sessionId: Id) {
		const { items } = await this.rpc.call("patch.list", { sessionId });
		if (sessionId === this.state.getState().id) this.state.setState({ items });
	}
	select(id: Id) {
		void this.load(id).catch(this.fail);
	}
	configure({ model, thinking }: Choice) {
		const sessionId = this.state.getState().id;
		void this.action(async () => {
			if (sessionId)
				await this.rpc.call("agent.configure", { sessionId, model, thinking });
			this.ws.prefs.state.setState({ model: modelKey(model), thinking });
		});
	}
	private async create({ model, thinking }: Choice) {
		const { session } = await this.rpc.call("agent.createSession", {
			model,
			thinking,
			instructions: this.ws.prefs.state.getState().instructions || undefined,
		});
		await this.load(session.id);
		return session.id;
	}
	newSession(choice: Choice) {
		void this.action(async () => {
			await this.create(choice);
		});
	}
	async addImages(files: File[], input: HTMLTextAreaElement) {
		const { images, processing } = this.state.getState();
		if (processing) return;
		if (files.length + images.length > chatImageLimit.count)
			return this.fail(Error("一次最多添加 8 张图片"));
		this.state.setState({ processing: true, error: "" });
		try {
			const prepared = [];
			for (const file of files) prepared.push(await prepareImage(file));
			const { images: current } = this.state.getState();
			input.setRangeText(
				(/图片 #\d+$/.test(input.value.slice(0, input.selectionStart))
					? " "
					: "") + tags(current.length, prepared.length),
				input.selectionStart,
				input.selectionEnd,
				"end",
			);
			input.focus();
			this.state.setState({
				images: [...current, ...prepared],
				draft: input.value,
			});
		} catch {
			this.fail(Error("无法读取图片"));
		} finally {
			this.state.setState({ processing: false });
		}
	}
	send(choice: Choice) {
		const { draft, id, images, processing } = this.state.getState();
		if (processing || (images.length && !choice.model.image)) return;
		const page =
			this.ws.visiblePage() ??
			this.ws.store.getState().frame?.position?.page ??
			1;
		const { cards, busy } = this.selections.state.getState();
		if (busy) return;
		const anchors = cards.flatMap((c) => c.anchors);
		const files = cards.flatMap((c) =>
			c.file ? [{ kind: "file" as const, path: c.file }] : [],
		);
		void this.action(async () => {
			const sessionId = id ?? (await this.create(choice));
			const uploaded = [];
			for (const { data, thumbnail } of images) {
				const stored = await this.rpc.call("agent.storeImage", {
					sessionId,
					data,
				});
				uploaded.push({ ...stored, thumbnail });
			}
			await this.rpc.call("agent.prompt", {
				page,
				...(uploaded.length ? { images: uploaded } : {}),
				sessionId,
				text: draft,
				anchors,
				...(files.length ? { files } : {}),
			});
			this.state.setState({ draft: "", images: [] });
			this.selections.remove(cards);
		});
	}
	stop() {
		const { id, runs } = this.state.getState();
		const last = runs.at(-1);
		if (id && last)
			void this.rpc
				.call("agent.abort", { sessionId: id, runId: last.runId })
				.catch(this.fail);
	}
	review(...[action, id]: ["accept" | "reject", Patch["id"]] | ["acceptAll"]) {
		const { items, id: sessionId } = this.state.getState();
		if (!sessionId) return;
		void this.action(async () => {
			try {
				if (action === "reject") {
					await this.rpc.call("patch.reject", { id });
					return;
				}
				await this.ws.settle();
				const ids = items
					.filter((i) => i.patch.status === "proposed")
					.map((i) => i.patch.id);
				const reviews =
					action === "acceptAll"
						? (await this.rpc.call("patch.acceptAll", { sessionId, ids }))
								.results
						: [await this.rpc.call("patch.accept", { id })];
				for (const r of reviews)
					if (r.outcome === "snapshot_failed") this.fail(r.snapshotError);
			} catch (e) {
				await this.reloadPatches(sessionId);
				throw e;
			}
		});
	}
	reveal(patch: Patch) {
		void this.action(async () => {
			const target = await this.rpc.call("sync.resolveAnchor", {
				anchor: patch.anchor,
			});
			const loc =
				target.status === "resolved"
					? target
					: await this.rpc.call("agent.locateBlock", {
							id: patch.anchor.blockId,
						});
			if (loc) this.ws.locations.show(loc, true);
			else if (
				this.ws.store.getState().files.some((f) => f.path === patch.anchor.path)
			)
				await this.ws.open(patch.anchor.path);
			else this.fail("引用文件已移除");
		});
	}
}
