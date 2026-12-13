import type { HistoryEntry, Session } from "@leaf/protocol";
import type { IDockviewPanelProps } from "dockview-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { Conversation } from "./agent-messages.tsx";
import type { HistoryView } from "./history-view.ts";
import { useStudio } from "./shell/workspace.ts";

type Props = { history: HistoryView };
export function Chat({ api, containerApi }: IDockviewPanelProps) {
	const { ws, state } = useStudio();
	useEffect(() => {
		state.setState({ chat: api.isVisible });
		const sub = containerApi.onDidActivePanelChange(({ panel }) => {
			if (panel && ["source", "diff", "chat"].includes(panel.id))
				state.setState({ chat: panel.id === "chat" });
		});
		return () => {
			sub.dispose();
			state.setState({ chat: false });
		};
	}, [api, containerApi, state]);
	const id = useStore(ws.agent.state, (s) => s.id);
	return id ? (
		<div className="agent chat">
			<Conversation agent={ws.agent} key={id} />
		</div>
	) : (
		<p className="empty">从历史中选择一条对话</p>
	);
}
function useSummary(session: Session) {
	const { ws } = useStudio();
	const ref = useRef<HTMLDivElement>(null);
	const [summary, set] = useState({ title: "Agent 对话", pending: false });
	useEffect(() => {
		const abort = new AbortController();
		const { signal } = abort;
		const params = { sessionId: session.id };
		const observer = new IntersectionObserver((entries) => {
			if (!entries.some((e) => e.isIntersecting)) return;
			observer.disconnect();
			void Promise.all([
				ws.rpc.call("agent.getSession", params, signal),
				ws.rpc.call("patch.list", { ...params, status: "proposed" }, signal),
			])
				.then(([{ runs }, { items }]) => {
					const q = runs[0]?.events.find((e) => e.type === "start");
					set({ title: q?.question.text || "新对话", pending: !!items.length });
				})
				.catch((e) => {
					if (!signal.aborted) ws.fault(e);
				});
		});
		if (ref.current) observer.observe(ref.current);
		return () => {
			observer.disconnect();
			abort.abort();
		};
	}, [ws, session]);
	return { ref, ...summary };
}
function SessionRow({ session }: { session: Session }) {
	const studio = useStudio();
	const { agent } = studio.ws;
	const chat = useStore(studio.state, (s) => s.chat);
	const { ref, pending, title } = useSummary(session);
	const current = useStore(agent.state, (s) => s.id === session.id);
	const proposed = useStore(agent.state, (s) =>
		s.items.some((i) => i.patch.status === "proposed"),
	);
	return (
		<div ref={ref} className="record conversation">
			<button
				type="button"
				data-session={session.id}
				aria-pressed={current && chat}
				title={title}
				onClick={() => {
					agent.show(false);
					agent.select(session.id);
					studio.compare("chat");
				}}
			>
				<span>{title}</span>
				{(current ? proposed : pending) && (
					<i className="outline-dot" title="待审提案" />
				)}
				<time>{time({ time: session.createdAt })}</time>
			</button>
		</div>
	);
}
export function label(e: HistoryEntry) {
	return e.kind === "snapshot"
		? `${e.source === "idle" ? "自动保存" : e.source === "translator" ? "翻译" : "智能助手"} · ${time(e)}`
		: `里程碑 · ${e.name}${e.source === "external" ? "（外部提交）" : ""}`;
}
export function time(e: { time: number }) {
	const date = new Date(e.time);
	const clock = date.toLocaleTimeString("zh-CN", {
		hour: "2-digit",
		minute: "2-digit",
		hour12: false,
	});
	return date.toDateString() === new Date().toDateString()
		? clock
		: `${date.getMonth() + 1}/${date.getDate()} ${clock}`;
}
function Entry({ e, history }: Props & { e: HistoryEntry }) {
	const studio = useStudio();
	const chat = useStore(studio.state, (s) => s.chat);
	const selected = useStore(history.state, (s) => !chat && s.selected === e.id);
	const restore = useStore(
		history.state,
		(s) => selected && !!s.diff?.files.length,
	);
	const { added, modified, deleted } = e.files;
	return (
		<div className={`record ${e.kind}`}>
			<button
				type="button"
				data-entry={e.id}
				data-source={e.source}
				aria-pressed={selected}
				onClick={() => {
					studio.compare();
					void history.choose(e.id);
				}}
				title={`${label(e)}\n${new Date(e.time).toLocaleString("zh-CN")} · ${e.id.slice(0, 7)}\n新增 ${added} · 修改 ${modified} · 删除 ${deleted}`}
			>
				<span>{label(e)}</span>
				{e.kind === "milestone" && <time>{time(e)}</time>}
			</button>
			{restore && (
				<button
					className="rollback"
					type="button"
					onClick={() => history.restore("project")}
				>
					回滚项目
				</button>
			)}
		</div>
	);
}

function TimelineHeader({ history }: Props) {
	const { ws } = useStudio();
	return (
		<div className="timeline-head">
			<strong>时间线</strong>
			<button
				type="button"
				title="刷新"
				aria-label="刷新"
				onClick={() => {
					if (history.state.getState().repository?.state === "ready")
						history.refresh();
					void ws.agent.list();
				}}
			>
				<svg
					aria-hidden="true"
					width="16"
					height="16"
					viewBox="0 0 16 16"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.5"
				>
					<path d="M14 6a6 6 0 1 0 0 4M14 1v5H9" />
				</svg>
			</button>
		</div>
	);
}
function rows(
	history: HistoryView,
	versions: HistoryEntry[],
	sessions: Session[],
) {
	const sorted = [...versions, ...sessions].sort((a, b) => stamp(b) - stamp(a));
	const output: (HistoryEntry | Session | HistoryEntry[])[] = [];
	for (const entry of sorted) {
		if ("source" in entry && entry.source === "idle") {
			const last = output.at(-1);
			if (Array.isArray(last)) last.push(entry);
			else output.push([entry]);
		} else output.push(entry);
	}
	return output.map((e) =>
		Array.isArray(e) ? (
			<Automatic key={e[0]?.id} entries={e} history={history} />
		) : "createdAt" in e ? (
			<SessionRow key={e.id} session={e} />
		) : (
			<Entry key={e.id} e={e} history={history} />
		),
	);
}
function stamp(entry: HistoryEntry | Session) {
	return "createdAt" in entry ? entry.createdAt : entry.time;
}
function Automatic({ entries, history }: Props & { entries: HistoryEntry[] }) {
	return (
		<details className="automatic">
			<summary>另有 {entries.length} 个自动保存版本</summary>
			{entries.map((v) => (
				<Entry key={v.id} e={v} history={history} />
			))}
		</details>
	);
}
export function Timeline({ history }: Props) {
	const { ws } = useStudio();
	const sessions = useStore(ws.agent.state, (s) => s.sessions);
	useEffect(() => {
		void ws.agent.list();
	}, [ws]);
	const list = useStore(history.state, (s) => s.page);
	return (
		<>
			<TimelineHeader history={history} />
			<div className="timeline">
				{!sessions.length && list?.entries.length === 0 && (
					<p>暂无历史。停笔两分钟后自动保存一个版本。</p>
				)}
				{rows(history, list?.entries ?? [], sessions)}
				{list?.next && (
					<button
						type="button"
						onClick={() => list.next && history.load(list.next)}
					>
						加载更早记录
					</button>
				)}
			</div>
		</>
	);
}
