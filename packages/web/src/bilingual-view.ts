import {
	type AlignmentEntry,
	type BlockId,
	type Params,
	type Result,
	texPath,
} from "@leaf/protocol";
import { createStore } from "zustand/vanilla";
import { paint } from "./bilingual-editor.ts";
import type { DocumentSession } from "./document.ts";
import type { WorkspaceView } from "./store.ts";

type State = {
	shown: boolean;
	data: Result<"bilingual.status"> | undefined;
	progress: Result<"bilingual.init"> | undefined;
	shadow: DocumentSession | undefined;
	current: BlockId | undefined;
	error: string;
};
export class BilingualView {
	readonly state = createStore<State>(() => ({
		shown: false,
		data: undefined,
		progress: undefined,
		shadow: undefined,
		current: undefined,
		error: "",
	}));
	private workspace: WorkspaceView;
	constructor(workspace: WorkspaceView) {
		this.workspace = workspace;
		const configure = (retries: number) =>
			void this.rpc.call("bilingual.configure", { retries }).catch(this.fail);
		configure(workspace.prefs.state.getState().retries);
		workspace.prefs.state.subscribe((p, old) => {
			if (p.retries !== old.retries) configure(p.retries);
		});
		workspace.store.subscribe((s, old) => {
			if (s.active !== old.active && this.state.getState().shown) {
				if (old.active) paint(old.active, "en");
				this.refresh(!old.active);
			}
		});
		workspace.rpc.on("bilingual.changed", (data) => this.receive(data));
		workspace.rpc.on("bilingual.progress", (progress) =>
			this.state.setState({ progress }),
		);
	}
	get rpc() {
		return this.workspace.rpc;
	}
	toggle = () => {
		const shown = !this.state.getState().shown;
		this.state.setState({ shown });
		if (shown) {
			this.workspace.agent.show(false);
			this.workspace.history.show(false);
			if (
				this.active &&
				!texPath.safeParse(this.active.path).success &&
				this.workspace.mainFile
			) {
				void this.workspace
					.open(this.workspace.mainFile)
					.then(() => this.refresh(true));
				return;
			}
			if (this.active) this.workspace.activateSource(this.active.path);
		}
		this.refresh(shown);
	};
	private get active() {
		return this.workspace.store.getState().active;
	}
	private heading: number | undefined;
	accountsChanged = () => {
		if (this.state.getState().shown) this.refresh();
	};
	private refresh(start = false) {
		this.heading = undefined;
		this.state.setState({
			shadow: undefined,
			data: undefined,
			current: undefined,
			error: "",
		});
		const active = this.active;
		if (!active || !texPath.safeParse(active.path).success) return;
		if (!this.state.getState().shown) return paint(active, "en");
		void this.rpc
			.call("bilingual.status", { path: active.path, resume: start })
			.then((data) => {
				this.receive(data);
				if (
					start &&
					this.state.getState().shown &&
					data.available &&
					(!data.direction || data.unfinished) &&
					data.progress?.state !== "running"
				)
					void this.init({ direction: "auto" });
			})
			.catch(this.fail);
	}
	private async attach(path: DocumentSession["path"]) {
		const shadow = await this.workspace.session(
			path,
			this.state.getState().data?.path,
		);
		const { data } = this.state.getState();
		if (data?.shadow?.path !== path) return;
		this.state.setState({ shadow });
		paint(shadow, "zh", data);
		if (this.heading !== undefined) this.alignHeading(this.heading);
	}
	alignHeading(from: number) {
		const { shown, data, shadow } = this.state.getState();
		if (!shown) return;
		if (!shadow) {
			this.heading = from;
			return;
		}
		this.heading = undefined;
		const row = data?.entries.find((e) => e.en?.range.from === from);
		const pos = row?.zh?.range.from;
		if (
			pos !== undefined &&
			shadow.synced &&
			shadow.version === data?.shadow?.version &&
			this.active?.view.state.selection.main.head === from
		)
			shadow.select(pos, pos, false);
	}
	private receive(data: Result<"bilingual.status">) {
		const { shown, data: old, shadow } = this.state.getState();
		const active = this.active;
		if (!shown || data.seq <= (old?.seq ?? -1)) return;
		if (data.path !== active?.path) {
			if (
				old &&
				(data.unfinished !== old.unfinished || data.requests !== old.requests)
			)
				this.state.setState({
					data: {
						...old,
						unfinished: data.unfinished,
						requests: data.requests,
					},
				});
			return;
		}
		this.state.setState({ data, progress: data.progress });
		paint(active, "en", data);
		if (!data.shadow) this.state.setState({ shadow: undefined });
		else if (shadow) paint(shadow, "zh", data);
		else if (!old?.shadow) void this.attach(data.shadow.path).catch(this.fail);
		if (shadow?.view.hasFocus) this.select("zh");
		else if (active.view.hasFocus || !old) this.select("en");
	}
	select = (side: "zh" | "en") => {
		const { data, shadow } = this.state.getState();
		const doc = side === "zh" ? shadow : this.active;
		if (!data || !doc || !doc.synced) return;
		const pos = doc.view.state.selection.main.head;
		let current: BlockId | undefined,
			distance = Infinity;
		for (const entry of data.entries) {
			const part = entry[side];
			if (!part) continue;
			const gap = Math.max(0, part.range.from - pos, pos - part.range.to);
			if (gap <= distance) {
				current = part.id;
				distance = gap;
			}
		}
		if (current) this.state.setState({ current });
	};
	position(entry: AlignmentEntry) {
		const part = entry.en ?? entry.zh;
		const doc = entry.en ? this.active : this.state.getState().shadow;
		if (!doc?.synced || !part || part.range.from > doc.view.state.doc.length)
			return "查看失败段落";
		return `${entry.en ? "原稿" : "译稿"}第 ${doc.view.state.doc.lineAt(part.range.from).number} 行`;
	}
	focus(entry: AlignmentEntry) {
		const { shadow } = this.state.getState();
		const part = entry.zh ?? entry.en,
			doc = entry.zh ? shadow : this.active;
		if (part && doc?.synced) {
			this.state.setState({ current: part.id });
			doc.select(part.range.from, part.range.from);
		}
	}
	fail = (e: unknown) =>
		this.state.setState({ error: e instanceof Error ? e.message : String(e) });
	async run(job: () => Promise<unknown>) {
		this.state.setState({ error: "" });
		try {
			await this.workspace.settle();
			await job();
		} catch (error) {
			this.fail(error);
		}
	}
	init(input: Params<"bilingual.init">) {
		return this.run(async () => {
			const progress = await this.rpc.call("bilingual.init", input);
			if (!this.state.getState().progress) this.state.setState({ progress });
		});
	}
	review(id: Params<"patch.accept">["id"], accept: boolean) {
		return this.run(async () => {
			if (!accept) return this.rpc.call("patch.reject", { id });
			const result = await this.rpc.call("patch.accept", { id });
			if (result.outcome === "snapshot_failed") this.fail(result.snapshotError);
			if (result.outcome === "conflicted") this.fail("原文有变，请重新翻译");
		});
	}
}
