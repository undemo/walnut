import {
	type HistoryEntry,
	LeafError,
	type Repository,
	type RestoreRequest,
	type Result,
	type RpcClient,
} from "@leaf/protocol";
import { createStore } from "zustand/vanilla";
import { requestAction } from "./shell/ActionDialog.tsx";

type Id = HistoryEntry["id"];
interface State {
	repository: Repository | null;
	active: boolean;
	page: Result<"history.list"> | null;
	selected: Id | null;
	diff: Result<"history.diff"> | null;
	recovery: Id | null;
	notice: { message: string; undo: string | null } | null;
	error: string;
	backgroundError: string;
	busy: string;
}

/** Mirror history on demand, keeping the editor independent of repository requests. */
export class HistoryView {
	readonly state = createStore<State>(() => ({
		repository: null,
		active: false,
		page: null,
		selected: null,
		diff: null,
		recovery: null,
		notice: null,
		error: "",
		backgroundError: "",
		busy: "",
	}));
	private pinned = false;
	private timer?: ReturnType<typeof setTimeout>;
	private listing?: AbortController;
	private reading?: AbortController;
	constructor(private rpc: RpcClient) {
		rpc.on("doc.updates", this.changed);
		rpc.on("fs.changed", this.changed);
		rpc.on("history.changed", (event) => {
			if ("restored" in event) this.changed();
			else if ("error" in event)
				this.state.setState({ backgroundError: event.error.message });
			else if ("repository" in event) {
				this.state.setState({
					repository: event.repository,
					backgroundError: "",
				});
				if (this.state.getState().active && !this.state.getState().page)
					void this.load();
			} else {
				if (event.entry.kind === "milestone") this.dismiss();
				this.state.setState({ backgroundError: "" });
				if (this.state.getState().active) void this.load();
			}
		});
	}
	readonly dismiss = () => {
		if (this.state.getState().notice) this.state.setState({ notice: null });
	};
	private readonly changed = () => {
		this.dismiss();
		const { active, selected, busy } = this.state.getState();
		if (!active || !selected || busy) return;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => void this.compare(selected), 350);
	};
	show(active: boolean) {
		clearTimeout(this.timer);
		if (!active) this.reading?.abort();
		this.state.setState({ active });
		if (active && this.state.getState().repository?.state === "ready")
			this.refresh();
	}
	readonly load = async (cursor?: string) => {
		this.listing?.abort();
		this.listing = new AbortController();
		const { signal } = this.listing;
		try {
			const next = await this.rpc.call(
				"history.list",
				cursor ? { cursor } : {},
				signal,
			);
			const { page, active, selected, busy } = this.state.getState();
			if (signal.aborted) return;
			this.state.setState({
				page:
					cursor && page
						? { ...next, entries: [...page.entries, ...next.entries] }
						: next,
			});
			if (!cursor && active && !busy) {
				const id = this.pinned ? selected : next.entries[0]?.id;
				if (id) void this.compare(id);
				else this.state.setState({ selected: null, diff: null });
			}
		} catch (e) {
			if (!signal.aborted) this.state.setState({ error: String(e) });
		}
	};
	readonly choose = (selected: Id) => {
		this.pinned = true;
		this.state.setState({ diff: null, error: "" });
		return this.compare(selected);
	};
	private async compare(selected: Id) {
		clearTimeout(this.timer);
		this.reading?.abort();
		this.reading = new AbortController();
		const { signal } = this.reading;
		if (this.state.getState().selected !== selected)
			this.state.setState({ selected, diff: null, error: "" });
		try {
			const diff = await this.rpc.call(
				"history.diff",
				{ from: selected, to: "current" },
				signal,
			);
			if (!signal.aborted) this.state.setState({ diff });
		} catch (e) {
			if (!signal.aborted) this.state.setState({ error: String(e) });
		}
	}
	readonly refresh = () => {
		this.state.setState({ error: "" });
		void this.load();
	};
	private async act(busy: string, job: () => Promise<void>) {
		if (this.state.getState().busy) return false;
		clearTimeout(this.timer);
		this.state.setState({ busy, error: "", notice: null, recovery: null });
		try {
			await job();
			return true;
		} catch (e) {
			if (e instanceof LeafError && e.recovery)
				this.state.setState({
					recovery: e.recovery.before,
					error: `${e.message}。已写入文件为 ${e.recovery.written.join("、") || "无"}`,
				});
			else
				this.state.setState({
					error: e instanceof Error ? e.message : String(e),
				});
			return false;
		} finally {
			this.state.setState({ busy: "" });
		}
	}
	readonly create = (name: string) =>
		this.act("正在创建里程碑…", async () => {
			const entry = await this.rpc.call("history.createMilestone", { name });
			this.pinned = false;
			await this.compare(entry.id);
		});
	readonly restore = (scope: RestoreRequest["scope"]) => {
		const { selected, diff } = this.state.getState();
		const currentTree = diff?.currentTree;
		if (!selected || !currentTree) return;
		const target =
			scope === "project"
				? "整个项目"
				: "blockId" in scope
					? `${scope.path} 中的这一段`
					: `文件 ${scope.path}`;
		const paired =
			scope !== "project" && !("blockId" in scope) && /\.tex$/i.test(scope.path)
				? "对应译稿和对齐记录会一同回滚。所选版本没有译稿时，将移除当前译稿。"
				: "";
		requestAction({
			title: "确认回滚",
			submit: "回滚",
			message: `将 ${target} 回滚到 ${selected.slice(0, 7)}？${paired}再次编辑、回滚或创建里程碑之前可撤销。`,
			run: () =>
				this.act("正在回滚…", async () => {
					const result = await this.rpc.call("history.restore", {
						entry: selected,
						scope,
						currentTree,
					});
					const what =
						scope === "project" ? "项目" : "blockId" in scope ? "段落" : "文件";
					if (result.undo)
						this.state.setState({
							notice: { message: `已回滚${what}`, undo: result.undo },
						});
					await this.choose(selected);
				}),
		});
	};

	readonly undo = async () => {
		const token = this.state.getState().notice?.undo;
		if (!token) return;
		const ok = await this.act("正在撤销…", async () => {
			await this.rpc.call("history.restore", { undo: token });
			this.state.setState({ notice: { message: "已撤销", undo: null } });
			const { active, selected } = this.state.getState();
			if (active && selected) await this.compare(selected);
		});
		if (!ok) {
			const { error } = this.state.getState();
			this.state.setState({ notice: { message: error, undo: null } });
		}
	};
}
