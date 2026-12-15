import {
	collab,
	getSyncedVersion,
	receiveUpdates,
	sendableUpdates,
} from "@codemirror/collab";
import { ChangeSet, EditorState, type Transaction } from "@codemirror/state";
import { EditorView, lineNumbers } from "@codemirror/view";
import {
	type DocState,
	type DocUpdates,
	type FilePath,
	type Result,
	type RpcClient,
	update,
} from "@leaf/protocol";
import { basicSetup } from "codemirror";
import { flash, flashes, stripes } from "./bilingual-editor.ts";
import { latex } from "./editor/code.ts";
import { problems } from "./editor/errors.tsx";
import { inline } from "./editor/Inline.tsx";
import { patchMarks } from "./patch-marks.ts";

const numberGutter = lineNumbers({
	domEventHandlers: {
		mousedown(view, line, event) {
			if (
				!(event instanceof MouseEvent) ||
				event.button !== 0 ||
				event.shiftKey ||
				event.ctrlKey ||
				event.metaKey ||
				event.altKey
			)
				return false;
			view.dispatch({ selection: { anchor: line.from } });
			view.focus();
			return true;
		},
	},
});
/** Keep pending changes alive when the user switches source files. */
export class DocumentSession {
	view: EditorView;
	private views = new Set<EditorView>();
	private dispatch = (
		transactions: readonly Transaction[],
		origin: EditorView,
	) => {
		const last = transactions.at(-1);
		if (last && transactions.some((t) => t.docChanged))
			void this.push(last.state);
		for (const view of this.views)
			if (view !== origin) view.update(transactions);
		origin.update(transactions);
	};
	mount(host: HTMLElement) {
		const view = this.view.dom.parentNode
			? new EditorView({
					state: this.view.state,
					dispatchTransactions: this.dispatch,
				})
			: this.view;
		this.views.add(view);
		const focus = () => {
			this.view = view;
		};
		view.dom.addEventListener("focusin", focus);
		host.replaceChildren(view.dom);
		view.requestMeasure();
		return () => {
			view.dom.removeEventListener("focusin", focus);
			view.dom.remove();
			if (this.views.size > 1) {
				this.views.delete(view);
				view.destroy();
				if (this.view === view) this.view = [...this.views][0] ?? this.view;
			}
		};
	}
	destroy() {
		for (const view of this.views) view.destroy();
		this.views.clear();
	}
	readonly dropCursors = new Set<{ pos: number }>();
	private sending: Promise<Result<"doc.push">> | undefined;
	constructor(
		readonly path: FilePath,
		state: DocState,
		private rpc: RpcClient,
		private fault: (message: string) => void,
		private visiblePage: () => number | undefined,
		private changed: (edit: boolean) => void,
		cursor: (offset: number) => void,
		hover: import("@codemirror/state").Extension,
	) {
		this.view = new EditorView({
			dispatchTransactions: this.dispatch,
			state: EditorState.create({
				doc: state.text,
				extensions: [
					numberGutter,
					basicSetup,
					hover,
					inline,
					problems.field,
					patchMarks.field,
					stripes.field,
					flashes.field,
					latex,
					EditorView.lineWrapping,
					collab({
						startVersion: state.version,
						clientID: crypto.randomUUID(),
					}),
					this.track(cursor),
				],
			}),
		});
		this.views.add(this.view);
	}
	private track(cursor: (offset: number) => void) {
		return EditorView.updateListener.of((change) => {
			if (change.view !== this.view) return;
			if (change.selectionSet || change.docChanged)
				cursor(change.state.selection.main.head);
			if (!change.docChanged) return;
			for (const mark of this.dropCursors)
				mark.pos = change.changes.mapPos(mark.pos, 1);
			this.changed(true);
		});
	}
	receive(event: DocUpdates) {
		const version = getSyncedVersion(this.view.state);
		if (event.version <= version) return;
		const transaction = receiveUpdates(
			this.view.state,
			event.updates
				.slice(Math.max(0, version - (event.version - event.updates.length)))
				.map((u) => ({ ...u, changes: ChangeSet.fromJSON(u.changes) })),
		);
		this.view.dispatch(transaction);
		if (event.origin === "translator" && transaction.docChanged)
			flash(this.view, transaction);
		this.changed(false);
		queueMicrotask(() => this.push());
	}
	get version() {
		return getSyncedVersion(this.view.state);
	}
	get synced() {
		return !sendableUpdates(this.view.state).length;
	}
	async settle() {
		while (!this.synced) {
			if (!this.sending) void this.push();
			await this.sending;
		}
	}
	async save() {
		await this.settle();
		await this.rpc.call("doc.save", { path: this.path });
	}
	private async push(state = this.view.state) {
		if (this.sending) return;
		const updates = sendableUpdates(state).map((u) =>
			update.parse({ clientID: u.clientID, changes: u.changes.toJSON() }),
		);
		if (!updates.length) return;
		try {
			this.sending = this.rpc.call("doc.push", {
				path: this.path,
				version: getSyncedVersion(state),
				visiblePage: this.visiblePage(),
				updates,
			});
			await this.sending;
			this.sending = undefined;
			if (sendableUpdates(this.view.state).length)
				queueMicrotask(() => this.push());
		} catch (error) {
			this.sending = undefined;
			this.fault(String(error));
		}
	}
	jump(number: number) {
		const line = this.view.state.doc.line(
			Math.min(this.view.state.doc.lines, number),
		);
		this.select(line.from, line.from);
	}
	select(from: number, to: number, focus = true) {
		this.view.dispatch({
			selection: { anchor: from, head: to },
			effects: EditorView.scrollIntoView(from, { y: "center" }),
		});
		if (focus) this.view.focus();
	}
}
