import type {
	Block,
	DocState,
	DocUpdates,
	FileEntry,
	FilePath,
	Payload,
	PreviewFrame,
	Result,
	RpcClient,
	Selection,
	Session,
	TexState,
} from "@leaf/protocol";
import { createStore } from "zustand/vanilla";
import { AgentView } from "./agent-view.ts";
import { BilingualView } from "./bilingual-view.ts";
import { DocumentSession } from "./document.ts";
import { lens } from "./editor/lens.ts";
import { HistoryView } from "./history-view.ts";
import { Locations } from "./locations.ts";
import { preferences } from "./settings/preferences.ts";

interface State {
	blocks: Block[];
	outline: Result<"project.outline">;
	cursor: number;
	currentVersion: number;
	files: FileEntry[];
	active: DocumentSession | null;
	frame: PreviewFrame | null;
	translated: boolean;
	paired: boolean;
	editing: boolean;
	log: string[];
	error: string;
}
/** Browser-side mirror and the open CodeMirror sessions for one RPC connection. */
export class WorkspaceView {
	readonly prefs = preferences();
	get storageId() {
		return this.rpc.address.searchParams.get("project") ?? this.mainFile;
	}
	readonly tex = createStore<TexState>(() => ({ hints: [], prefetch: [] }));
	readonly store = createStore<State>(() => ({
		files: [],
		blocks: [],
		outline: { items: [], labels: [] },
		cursor: 0,
		currentVersion: 0,
		active: null,
		frame: null,
		translated: false,
		paired: false,
		editing: false,
		log: [],
		error: "",
	}));
	private sessions = new Map<
		FilePath,
		{ source: FilePath; ready: Promise<DocumentSession>; close: () => void }
	>();
	readonly transfers = createStore<
		Record<string, { name: string; loaded: number | null; total: number }>
	>(() => ({}));
	readonly locations = new Locations(this);
	private dirty = new Set<FilePath>();
	synchronized() {
		return !this.dirty.size;
	}
	private changed(doc: DocumentSession, edit: boolean) {
		if (edit) {
			this.locations.edited();
			if (
				doc.path.startsWith(".leaf/zh/") === this.rpc.translated &&
				!this.store.getState().editing
			)
				this.store.setState({ editing: true });
			this.history.dismiss();
		}
		if (doc.synced && doc === this.store.getState().active)
			this.store.setState({ currentVersion: doc.version });
		if (doc.synced) this.dirty.delete(doc.path);
		else this.dirty.add(doc.path);
		this.locations.progress();
	}
	private focus = 0;
	mainFile?: FilePath;
	openChatImage: (sessionId: Session["id"], id: string, title: string) => void =
		() => {};
	activateSource: (path: FilePath) => void = () => {};
	visiblePage: () => number | undefined = () => undefined;
	matches(index: number, hash: string) {
		return this.store
			.getState()
			.frame?.pages.some((p) => p.index === index && p.hash === hash);
	}
	requested(index: number, hash: string, scale: number) {
		const f = this.store.getState().frame;
		this.note(
			`PNG #${f?.revision}.${f?.seq} · 第 ${index} 页 · ${scale}× · ${hash.slice(0, 8)}`,
		);
	}
	readonly history: HistoryView;
	readonly agent: AgentView;
	readonly bilingual: BilingualView;
	async settle() {
		for (const path of this.dirty) {
			const doc = await this.sessions.get(path)?.ready;
			await doc?.settle();
		}
	}
	constructor(readonly rpc: RpcClient) {
		this.history = new HistoryView(rpc);
		this.agent = new AgentView(this);
		this.bilingual = new BilingualView(this);
	}
	note(message: string) {
		this.store.setState((s) => ({ log: [message, ...s.log].slice(0, 80) }));
	}
	readonly fault = (error: unknown) =>
		this.store.setState({ error: String(error) });
	private attach(path: FilePath, state: DocState) {
		const session: DocumentSession = new DocumentSession(
			path,
			state,
			this.rpc,
			this.fault,
			() => this.visiblePage(),
			(edit) => this.changed(session, edit),
			(cursor) => {
				if (this.store.getState().active === session)
					this.store.setState({ cursor });
			},
			lens(this),
		);
		return session;
	}
	private load(path: FilePath, source: FilePath) {
		const queue: DocUpdates[] = [];
		let session: DocumentSession | undefined,
			closed = false;
		const off = this.rpc.on("doc.updates", (event) => {
			if (event.path !== path) return;
			if (session) session.receive(event);
			else queue.push(event);
		});
		const ready = this.rpc
			.call("doc.open", { path })
			.then((state) => {
				session = this.attach(path, state);
				if (closed) {
					session.destroy();
					throw new Error("文件已移除");
				}
				for (const event of queue) session.receive(event);
				return session;
			})
			.catch((error) => {
				off();
				if (!closed) this.sessions.delete(path);
				throw error;
			});
		const handle = {
			source,
			ready,
			close: () => {
				closed = true;
				off();
				session?.destroy();
			},
		};
		this.sessions.set(path, handle);
		return handle;
	}
	session(path: FilePath, source = path) {
		return (this.sessions.get(path) ?? this.load(path, source)).ready;
	}
	activate(active: DocumentSession, reveal = true) {
		this.store.setState({
			active,
			...(active === this.store.getState().active ? {} : { blocks: [] }),
			currentVersion: active.version,
			cursor: active.view.state.selection.main.head,
		});
		if (reveal) this.activateSource(active.path);
	}
	async open(path: FilePath, line?: number) {
		this.locations.cancel();
		const ticket = ++this.focus;
		try {
			const active = await this.session(path);
			if (ticket !== this.focus) return;
			this.activate(active);
			if (line !== undefined) requestAnimationFrame(() => active.jump(line));
		} catch (err) {
			this.fault(err);
		}
	}
	async reveal(
		loc: Pick<Selection, "path" | "version" | "range">,
		guard: () => void,
		cursor = false,
	) {
		++this.focus;
		const active = await this.session(loc.path);
		guard();
		const select = () => {
			guard();
			if (!active.synced || active.version !== loc.version)
				throw Error("源码已更新，请重试");
			active.select(loc.range.from, cursor ? loc.range.from : loc.range.to);
		};
		if (!active.synced || active.version !== loc.version)
			throw Error("源码已更新，请重试");
		this.activate(active);
		if (!active.view.dom.isConnected)
			await new Promise<void>((resolve) =>
				requestAnimationFrame(() => resolve()),
			);
		select();
	}
	async switchPdf(translated: boolean) {
		if (translated === this.rpc.translated) return;
		this.locations.cancel();
		this.locations.clearSnapshot();
		this.rpc.translated = translated;
		this.store.setState({ translated, frame: null, editing: false });
		try {
			const frame = await this.rpc.call("preview.select", { translated });
			if (frame && this.rpc.translated === translated) this.show(frame);
		} catch (error) {
			this.fault(error);
			if (translated) void this.switchPdf(false);
		}
	}
	private show = (frame: PreviewFrame) => {
		const previous = this.store.getState().frame;
		if (
			previous &&
			(previous.revision > frame.revision ||
				(previous.revision === frame.revision &&
					(previous.seq >= frame.seq ||
						(previous.stage === "converged" && frame.stage === "live"))))
		)
			return;
		if (previous && previous.revision !== frame.revision)
			this.locations.clearSnapshot();
		const t = frame.timings;
		const raster =
			t.rasterMs === undefined ? "" : ` · 光栅 ${t.rasterMs.toFixed(1)}`;
		const entry = `#${frame.revision}.${frame.seq} ${frame.stage} · 总计 ${t.totalMs.toFixed(1)} ms · 排队 ${t.queueMs.toFixed(1)} · 引擎 ${t.engineMs.toFixed(1)}${raster}`;
		this.store.setState((s) => ({
			frame,
			editing: false,
			log: [entry, ...s.log].slice(0, 80),
		}));
		this.locations.progress();
	};
	private async refresh(event: Payload<"fs.changed">) {
		const { removed, moved } = event;
		this.agent.selections.changed(event);
		const current = this.store.getState().active?.path;
		const next = moved?.find((m) => m.from === current)?.to ?? this.mainFile;
		for (const [path, handle] of this.sessions) {
			if (!removed.includes(handle.source)) continue;
			if (current === path) this.store.setState({ active: null });
			handle.close();
			this.sessions.delete(path);
			this.dirty.delete(path);
			this.locations.edited();
		}
		if (current && removed.includes(current) && next && !removed.includes(next))
			void this.open(next);
		try {
			this.store.setState({ files: await this.rpc.call("fs.list", {}) });
		} catch (err) {
			this.fault(err);
		}
	}
	async start() {
		this.rpc.on("tex.changed", (state) => this.tex.setState(state, true));
		this.rpc.on("preview.started", ({ translated, revision }) => {
			const view = this.store.getState();
			if (
				translated === view.translated &&
				revision > (view.frame?.revision ?? 0)
			)
				this.store.setState({ editing: true });
		});
		this.rpc.on("preview.frame", (frame) => {
			if (!this.rpc.translated) this.show(frame);
		});
		this.rpc.on("preview.translation", (frame) => {
			if (this.rpc.translated) this.show(frame);
		});
		this.rpc.on("bilingual.changed", (data) =>
			this.store.setState({ paired: !!data.direction }),
		);
		this.rpc.on("doc.updates", (e) =>
			this.note(`doc.updates · ${e.path} v${e.version} · ${e.origin}`),
		);
		this.rpc.on("fs.changed", (e) => void this.refresh(e));
		try {
			const info = await this.rpc.call("project.open", { root: "." });
			this.mainFile = info.mainFile;
			void this.rpc
				.call("bilingual.status", { path: info.mainFile })
				.then((data) => this.store.setState({ paired: !!data.direction }))
				.catch(this.fault);
			const id = this.rpc.address.searchParams.get("project");
			if (id) localStorage.setItem(`walnut.recent.${id}`, String(Date.now()));
			const frame = await this.rpc.call("preview.current", {});
			if (frame) this.show(frame);
			this.history.state.setState({ repository: info.repository });
			this.store.setState({ files: info.files });
			void this.open(info.mainFile);
			void this.rpc
				.call("tex.current", {})
				.then((state) => this.tex.setState(state, true))
				.catch(this.fault);
		} catch (err) {
			this.fault(err);
		}
	}
}
