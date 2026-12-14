import {
	LeafError,
	type Params,
	type Rect,
	type Selection,
	type View,
} from "@leaf/protocol";
import { createStore } from "zustand/vanilla";
import { type DisplayPage, flash } from "./sheet.ts";
import type { WorkspaceView } from "./store.ts";

interface Inspector {
	items: Selection[];
	saved: Selection | null;
	snapshot: string;
	message: string;
	box: boolean;
	popup?: { page: number; x: number; y: number } | undefined;
}
const retry = "预览更新中，请在新页面上重试";
type Guard = () => void;
type Located = Pick<Selection, "path" | "version" | "range">;
export class Locations {
	readonly state = createStore<Inspector>(() => ({
		items: [],
		saved: null,
		snapshot: "",
		message: "",
		box: false,
	}));
	private action: AbortController | undefined;
	private wake: (() => void) | undefined;
	constructor(private ws: WorkspaceView) {}
	progress() {
		this.wake?.();
	}
	edited() {
		this.cancel();
		this.clearSnapshot();
	}
	clearSnapshot() {
		if (this.state.getState().snapshot) this.state.setState({ snapshot: "" });
	}
	cancel() {
		this.action?.abort();
		if (this.state.getState().popup) this.state.setState({ popup: undefined });
		this.wake?.();
		if (this.action) this.state.setState({ message: "" });
		this.action = undefined;
		this.following = false;
	}
	private run(fn: (signal: AbortSignal, guard: Guard) => Promise<void>) {
		this.cancel();
		const action = new AbortController();
		this.action = action;
		this.state.setState({ message: "" });
		void fn(action.signal, () => action.signal.throwIfAborted())
			.catch((err: unknown) => {
				if (!action.signal.aborted && !this.following)
					this.state.setState({
						message: err instanceof Error ? err.message : String(err),
					});
			})
			.finally(() => {
				if (this.action === action) {
					this.action = undefined;
					this.following = false;
				}
			});
	}
	private async onProgress(
		signal: AbortSignal,
		attempt: () => Promise<boolean>,
	) {
		while (!signal.aborted) {
			const changed = Promise.withResolvers<void>();
			this.wake = changed.resolve;
			try {
				if (await attempt()) return;
				await changed.promise;
			} finally {
				if (this.wake === changed.resolve) this.wake = undefined;
			}
		}
		signal.throwIfAborted();
	}
	private async synced(signal: AbortSignal) {
		if (!this.ws.synchronized())
			await this.onProgress(signal, async () => this.ws.synchronized());
		signal.throwIfAborted();
	}
	private screen(p: DisplayPage, view?: View) {
		const f = this.ws.store.getState().frame;
		if (
			!f ||
			(view && (view.revision !== f.revision || view.seq > f.seq)) ||
			!this.ws.matches(p.page, p.hash) ||
			p.image.dataset.hash !== p.hash ||
			!p.image.isConnected
		)
			throw Error(retry);
	}
	private following = false;
	stopFollowing() {
		if (this.following) this.cancel();
	}
	forward(align?: number) {
		// A delayed scroll from the previous paragraph must not cancel an explicit jump.
		if (align !== undefined && this.action && !this.following) return;
		const doc = this.ws.store.getState().active;
		if (!doc) return;
		const { from, to } = doc.view.state.selection.main;
		this.run(async (signal, guard) => {
			this.following = align !== undefined;
			if (!doc.synced && align === undefined)
				this.state.setState({ message: "正在等待预览定位…" });
			await this.synced(signal);
			const source = {
				path: doc.path,
				version: doc.version,
				range: { from, to },
			};
			await this.onProgress(signal, async () => {
				guard();
				const frame = this.ws.store.getState().frame;
				if (
					frame &&
					(await this.tryForward(
						{ ...source, revision: frame.revision, seq: frame.seq },
						signal,
						align,
					))
				)
					return true;
				if (align === undefined)
					this.state.setState({ message: "正在等待预览定位…" });
				return false;
			});
		});
	}
	private async tryForward(
		p: Params<"sync.forward">,
		signal: AbortSignal,
		align?: number,
	) {
		try {
			const r = await this.ws.rpc.call("sync.forward", p, signal);
			signal.throwIfAborted();
			const f = this.ws.store.getState().frame;
			if (!f || f.revision !== r.revision || f.seq < r.seq) return false;
			if (!r.hits.length) {
				if (align === undefined)
					this.state.setState({
						message: "此处没有独立的 PDF 位置，请选择正文或标题",
					});
				return true;
			}
			if (!flash(r.hits, f, align)) return false;
			this.state.setState({ message: "" });
			return true;
		} catch (err) {
			signal.throwIfAborted();
			if (err instanceof LeafError && err.code === "sync_pending") return false;
			throw err;
		}
	}
	backward(p: DisplayPage, x: number, y: number) {
		this.run(async (signal, guard) => {
			await this.synced(signal);
			const r = await this.ws.rpc.call(
				"sync.backward",
				{ ...p.view, page: p.page, hash: p.hash, x, y },
				signal,
			);
			guard();
			this.screen(p, r);
			if (r.target)
				await this.ws.reveal(
					r.target,
					() => {
						guard();
						this.screen(p, r);
					},
					true,
				);
			else this.state.setState({ message: "此处没有源码位置" });
		});
	}
	box(p: DisplayPage, rect: Rect) {
		const ticket = this.ws.agent.selections.cancel();
		this.run(async (signal, guard) => {
			await this.synced(signal);
			const r = await this.ws.rpc.call(
				"sync.resolveSelection",
				{ ...p.view, page: p.page, hash: p.hash, rect },
				signal,
			);
			const valid = () => {
				guard();
				this.screen(p, r);
			};
			valid();
			await this.items(r.items, valid, r.snapshotUrl);
			this.ws.agent.selections.pdf(r.items, ticket);
			if (r.items.length)
				this.state.setState({
					popup: {
						page: p.page,
						x: (100 * (rect.x + rect.width / 2)) / p.width,
						y: (100 * (rect.y + rect.height)) / p.height,
					},
				});
		});
	}
	private async items(items: Selection[], guard: Guard, snapshot?: string) {
		if (items[0]) await this.ws.reveal(items[0], guard);
		guard();
		this.state.setState({
			items,
			snapshot: snapshot ?? "",
			message: items.length ? "" : "框内没有可定位内容",
		});
	}
	heading(item: Located) {
		this.run(async (_, guard) => {
			await this.ws.reveal(item, guard, true);
			guard();
			this.ws.bilingual.alignHeading(item.range.from);
			this.forward();
		});
	}
	show(item: Located, forward = false) {
		this.run(async (_, guard) => {
			await this.ws.reveal(item, guard);
			if (forward) this.forward();
		});
	}
	save(saved: Selection) {
		this.state.setState({ saved, message: "锚点已保存" });
	}
	resolve() {
		const saved = this.state.getState().saved;
		if (!saved) return;
		this.run(async (signal, guard) => {
			await this.synced(signal);
			const r = await this.ws.rpc.call(
				"sync.resolveAnchor",
				{ anchor: saved.anchor },
				signal,
			);
			guard();
			if (r.status === "lost") {
				this.state.setState({ message: "锚点已丢失", items: [], snapshot: "" });
				return;
			}
			const item = { ...saved, ...r };
			await this.items([item], guard);
			this.state.setState({ message: "已重新定位" });
		});
	}
}
