import type { Workspace } from "../workspace/workspace.ts";
import type { LiveSession } from "./engines.ts";
export type Inputs = Pick<Workspace, "root" | "on" | "open" | "flush" | "list">;

/** Coalesce editor and disk changes while the session is rendering or restarting. */
export class PendingInputs {
	private edits = new Map<string, string>();
	private external = new Set<string>();
	private visible = 0;
	constructor(workspace: Inputs, schedule: () => void) {
		workspace.on("change", (e) => {
			if (e.path.startsWith(".")) return;
			this.edits.set(e.path, workspace.open(e.path).text);
			this.external.delete(e.path);
			if (e.visiblePage) this.visible = e.visiblePage;
			schedule();
		});
		workspace.on("files", (e) => {
			for (const path of e.removed) {
				if (path.startsWith(".")) continue;
				this.edits.delete(path);
				this.external.add(path);
			}
			for (const path of [...e.added, ...e.modified])
				if (!path.startsWith(".") && !this.edits.has(path))
					this.external.add(path);
			if (this.external.size) schedule();
		});
	}
	get visiblePage() {
		return this.visible;
	}
	async submit(session: LiveSession, revision: number) {
		const texts = [...this.edits].map(([path, text]) => ({ path, text }));
		const external = [...this.external];
		this.edits.clear();
		this.external.clear();
		try {
			await session.submit(revision, texts, external, this.visible);
		} catch (err) {
			for (const s of texts)
				if (!this.edits.has(s.path)) this.edits.set(s.path, s.text);
			for (const p of external) this.external.add(p);
			throw err;
		}
	}
}
