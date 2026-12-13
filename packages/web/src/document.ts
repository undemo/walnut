import {
	collab,
	getSyncedVersion,
	receiveUpdates,
	sendableUpdates,
} from "@codemirror/collab";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { ChangeSet, EditorState } from "@codemirror/state";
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
import { problems } from "./editor/errors.tsx";
import { inline } from "./editor/Inline.tsx";
import { mathPreview } from "./math.ts";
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
	readonly view: EditorView;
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
			dispatchTransactions: (transactions, view) => {
				const last = transactions.at(-1);
				if (last && transactions.some((t) => t.docChanged))
					void this.push(last.state);
				view.update(transactions);
			},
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
					mathPreview,
					EditorView.lineWrapping,
					StreamLanguage.define(stex),
					collab({
						startVersion: state.version,
						clientID: crypto.randomUUID(),
					}),
					this.track(cursor),
				],
			}),
		});
	}
	private track(cursor: (offset: number) => void) {
		return EditorView.updateListener.of((change) => {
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
	select(from: number, to: number) {
		this.view.dispatch({
			selection: { anchor: from, head: to },
			effects: EditorView.scrollIntoView(from, { y: "center" }),
		});
		this.view.focus();
	}
}
