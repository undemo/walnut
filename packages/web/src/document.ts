import {
	collab,
	getSyncedVersion,
	receiveUpdates,
	sendableUpdates,
} from "@codemirror/collab";
import { StreamLanguage } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { ChangeSet, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import {
	type DocState,
	type DocUpdates,
	type FilePath,
	type RpcClient,
	update,
} from "@leaf/protocol";
import { basicSetup } from "codemirror";
import { mathPreview } from "./math.ts";
/** Keep pending changes alive when the user switches source files. */
export class DocumentSession {
	readonly view: EditorView;
	private sending = false;
	constructor(
		readonly path: FilePath,
		state: DocState,
		private rpc: RpcClient,
		private fault: (message: string) => void,
		private visiblePage: () => number | undefined,
	) {
		this.view = new EditorView({
			state: EditorState.create({
				doc: state.text,
				extensions: [
					basicSetup,
					mathPreview,
					EditorView.lineWrapping,
					StreamLanguage.define(stex),
					collab({
						startVersion: state.version,
						clientID: crypto.randomUUID(),
					}),
					EditorView.updateListener.of((change) => {
						if (change.docChanged) queueMicrotask(() => this.push());
					}),
				],
			}),
		});
	}
	receive(event: DocUpdates) {
		const version = getSyncedVersion(this.view.state);
		if (event.version <= version) return;
		this.view.dispatch(
			receiveUpdates(
				this.view.state,
				event.updates
					.slice(Math.max(0, version - (event.version - event.updates.length)))
					.map((u) => ({ ...u, changes: ChangeSet.fromJSON(u.changes) })),
			),
		);
		queueMicrotask(() => this.push());
	}
	private async push() {
		if (this.sending) return;
		const state = this.view.state;
		const updates = sendableUpdates(state).map((u) =>
			update.parse({ clientID: u.clientID, changes: u.changes.toJSON() }),
		);
		if (!updates.length) return;
		this.sending = true;
		try {
			await this.rpc.call("doc.push", {
				path: this.path,
				version: getSyncedVersion(state),
				visiblePage: this.visiblePage(),
				updates,
			});
			this.sending = false;
			if (sendableUpdates(this.view.state).length)
				queueMicrotask(() => this.push());
		} catch (error) {
			this.sending = false;
			this.fault(String(error));
		}
	}
	jump(number: number) {
		const line = this.view.state.doc.line(
			Math.min(this.view.state.doc.lines, number),
		);
		this.view.dispatch({
			selection: { anchor: line.from },
			effects: EditorView.scrollIntoView(line.from, { y: "center" }),
		});
		this.view.focus();
	}
}
