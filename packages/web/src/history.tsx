import { useState } from "react";
import { useStore } from "zustand";
import { Differences } from "./history-diff.tsx";
import type { HistoryView } from "./history-view.ts";
import { useStudio } from "./shell/workspace.ts";
import { label, Timeline, time } from "./timeline.tsx";

type Props = { history: HistoryView };

function focusInput(node: HTMLInputElement | null) {
	node?.focus();
}
function Milestone({ history: { create } }: Props) {
	const [name, setName] = useState("");
	const studio = useStudio();
	const editing = useStore(studio.state, (s) => s.milestone);
	if (!editing)
		return (
			<button type="button" className="new-version" onClick={studio.milestone}>
				＋ 创建里程碑
			</button>
		);
	return (
		<form
			onSubmit={async (e) => {
				e.preventDefault();
				if (await create(name)) {
					setName("");
					studio.state.setState({ milestone: false });
				}
			}}
		>
			<input
				ref={focusInput}
				onKeyDown={(e) => {
					if (e.key === "Escape") studio.state.setState({ milestone: false });
				}}
				required
				aria-label="里程碑名称"
				placeholder="输入里程碑名称"
				value={name}
				onChange={(e) => setName(e.target.value)}
			/>
			<button type="submit" disabled={!name.trim()} aria-label="创建里程碑">
				✓
			</button>
		</form>
	);
}

export function Comparison({ history }: Props) {
	const { page, selected, diff, error } = useStore(history.state);
	const entry = page?.entries.find((e) => e.id === selected);
	if (!selected) return <p className="empty">从历史中选择一个版本查看差异</p>;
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
	const studio = useStudio();
	const { busy, error, recovery, repository } = useStore(history.state);
	return (
		<fieldset className="history" disabled={!!busy} aria-busy={!!busy}>
			{repository?.state === "ready" && <Milestone history={history} />}
			{busy && <output>{busy}</output>}
			{error && <p role="alert">{error}</p>}
			{recovery && (
				<button
					type="button"
					onClick={() => {
						studio.compare();
						void history.choose(recovery);
					}}
				>
					查看恢复点 · {recovery.slice(0, 7)}
				</button>
			)}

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
