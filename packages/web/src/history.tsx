import type { HistoryEntry } from "@leaf/protocol";
import { useState } from "react";
import { useStore } from "zustand";
import { Differences } from "./history-diff.tsx";
import type { HistoryView } from "./history-view.ts";

type Props = { history: HistoryView };

function label(e: HistoryEntry) {
	return e.kind === "snapshot"
		? `${e.source === "idle" ? "自动保存" : e.source === "translator" ? "翻译" : "智能助手"} · ${time(e)}`
		: `里程碑 · ${e.name}${e.source === "external" ? "（外部提交）" : ""}`;
}
function time(e: HistoryEntry) {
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
function Entry({ e, history }: { e: HistoryEntry; history: HistoryView }) {
	const selected = useStore(history.state, (s) => s.selected === e.id);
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
				onClick={() => history.choose(e.id)}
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
	return (
		<div className="timeline-head">
			<strong>时间线</strong>
			<button
				type="button"
				title="刷新"
				aria-label="刷新"
				onClick={history.refresh}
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
function records(entries: HistoryEntry[], history: HistoryView) {
	const rows = [];
	for (let i = 0; i < entries.length; ) {
		const e = entries[i++];
		if (!e) break;
		if (e.source !== "idle") {
			rows.push(<Entry key={e.id} e={e} history={history} />);
			continue;
		}
		const start = i - 1;
		while (entries[i]?.source === "idle") i++;
		const group = entries.slice(start, i);
		rows.push(
			<details key={e.id} className="automatic">
				<summary>另有 {group.length} 个自动保存版本</summary>
				{group.map((v) => (
					<Entry key={v.id} e={v} history={history} />
				))}
			</details>,
		);
	}
	return rows;
}

function Timeline({ history }: Props) {
	const list = useStore(history.state, (s) => s.page);
	return (
		<>
			<TimelineHeader history={history} />
			<div className="timeline">
				{list?.entries.length === 0 && (
					<p>暂无历史。停笔两分钟后自动保存一个版本。</p>
				)}
				{list && records(list.entries, history)}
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

function Milestone({ history: { create } }: Props) {
	const [name, setName] = useState("");
	return (
		<form
			onSubmit={async (e) => {
				e.preventDefault();
				if (await create(name)) setName("");
			}}
		>
			<input
				required
				aria-label="里程碑名称"
				placeholder="输入里程碑名称"
				value={name}
				onChange={(e) => setName(e.target.value)}
			/>
			<button
				type="submit"
				disabled={!name.trim()}
				title="将当前项目提交到当前 Git 分支"
			>
				<svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16">
					<path
						d="m2 8 4 4 8-9"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.7"
					/>
				</svg>
				创建里程碑
			</button>
		</form>
	);
}

function Comparison({ history }: Props) {
	const { page, selected, diff, error } = useStore(history.state);
	const entry = page?.entries.find((e) => e.id === selected);
	if (!selected) return <div className="comparison" />;
	const target = entry
		? entry.kind === "milestone"
			? `${label(entry)} ${time(entry)}`
			: label(entry)
		: selected.slice(0, 7);
	return (
		<div className="comparison" key={selected}>
			<details open className="changes">
				<summary>
					<strong title={target}>自 {target} 以来的改动</strong>
					{diff && <span>{diff.files.length}</span>}
				</summary>
				{diff ? (
					<Differences files={diff.files} restore={history.restore} />
				) : (
					!error && <p>正在读取差异…</p>
				)}
			</details>
		</div>
	);
}
export function HistoryPanel({ history }: Props) {
	const { busy, error, recovery } = useStore(history.state);
	return (
		<fieldset className="history" disabled={!!busy} aria-busy={!!busy}>
			<Milestone history={history} />
			{busy && <output>{busy}</output>}
			{error && <p role="alert">{error}</p>}
			{recovery && (
				<button type="button" onClick={() => history.choose(recovery)}>
					查看恢复点 · {recovery.slice(0, 7)}
				</button>
			)}
			<Comparison history={history} />
			<Timeline history={history} />
		</fieldset>
	);
}

export function RestoreNotice({ history }: Props) {
	const notice = useStore(history.state, (s) => s.notice);
	const busy = useStore(history.state, (s) => s.busy);
	if (!notice && busy !== "正在撤销…") return null;
	return (
		<div className="restore-notice">
			<output>{notice?.message ?? busy}</output>
			{notice?.undo && (
				<>
					<span aria-hidden="true">·</span>
					<button type="button" disabled={!!busy} onClick={history.undo}>
						撤销
					</button>
				</>
			)}
			{notice && (
				<button type="button" aria-label="关闭提示" onClick={history.dismiss}>
					×
				</button>
			)}
		</div>
	);
}
