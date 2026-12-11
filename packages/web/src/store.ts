import type {
	DocUpdates,
	FileEntry,
	FilePath,
	PreviewFrame,
	RpcClient,
} from "@leaf/protocol";
import { createStore } from "zustand/vanilla";
import { DocumentSession } from "./document.ts";

interface State {
	files: FileEntry[];
	active: DocumentSession | null;
	frame: PreviewFrame | null;
	log: string[];
	error: string;
}
/** Browser-side mirror and the open CodeMirror sessions for one RPC connection. */
export class WorkspaceView {
	readonly store = createStore<State>(() => ({
		files: [],
		active: null,
		frame: null,
		log: [],
		error: "",
	}));
	private sessions = new Map<
		FilePath,
		{ ready: Promise<DocumentSession>; close: () => void }
	>();
	private focus = 0;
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
	constructor(readonly rpc: RpcClient) {}
	note(message: string) {
		this.store.setState((s) => ({ log: [message, ...s.log].slice(0, 80) }));
	}
	readonly fault = (error: unknown) =>
		this.store.setState({ error: String(error) });
	private load(path: FilePath) {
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
				session = new DocumentSession(path, state, this.rpc, this.fault, () =>
					this.visiblePage(),
				);
				if (closed) {
					session.view.destroy();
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
			ready,
			close: () => {
				closed = true;
				off();
				session?.view.destroy();
			},
		};
		this.sessions.set(path, handle);
		return handle;
	}
	async open(path: FilePath, line?: number) {
		const ticket = ++this.focus;
		try {
			const active = await (this.sessions.get(path) ?? this.load(path)).ready;
			if (ticket !== this.focus) return;
			this.store.setState({ active });
			if (line !== undefined) requestAnimationFrame(() => active.jump(line));
		} catch (err) {
			this.fault(err);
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
		const t = frame.timings;
		const raster =
			t.rasterMs === undefined ? "" : ` · 光栅 ${t.rasterMs.toFixed(1)}`;
		const entry = `#${frame.revision}.${frame.seq} ${frame.stage} · 总计 ${t.totalMs.toFixed(1)} ms · 排队 ${t.queueMs.toFixed(1)} · 引擎 ${t.engineMs.toFixed(1)}${raster}`;
		this.store.setState((s) => ({
			frame,
			log: [entry, ...s.log].slice(0, 80),
		}));
	};
	private async refresh(removed: FilePath[]) {
		for (const path of removed) {
			this.sessions.get(path)?.close();
			this.sessions.delete(path);
			if (this.store.getState().active?.path === path)
				this.store.setState({ active: null });
		}
		try {
			this.store.setState({ files: await this.rpc.call("fs.list", {}) });
		} catch (err) {
			this.fault(err);
		}
	}
	async start() {
		this.rpc.on("preview.frame", this.show);
		this.rpc.on("doc.updates", (e) =>
			this.note(`doc.updates · ${e.path} v${e.version} · ${e.origin}`),
		);
		this.rpc.on("fs.changed", (e) => void this.refresh(e.removed));
		try {
			const info = await this.rpc.call("project.open", { root: "." });
			this.store.setState({ files: info.files });
			void this.open(info.mainFile);
			const frame = await this.rpc.call("preview.current", {});
			if (frame) this.show(frame);
		} catch (err) {
			this.fault(err);
		}
	}
}
