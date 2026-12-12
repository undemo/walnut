import { useState } from "react";
import { useStore } from "zustand";
import { AgentPanel } from "./agent.tsx";
import { BilingualPanel } from "./bilingual.tsx";
import { FileTree } from "./files.tsx";
import { HistoryPanel } from "./history.tsx";
import type { HistoryView } from "./history-view.ts";
import type { WorkspaceView } from "./store.ts";
import "./history.css";

function Setup({ history }: { history: HistoryView }) {
	const { repository: repo, active, busy, error } = useStore(history.state);
	const [later, dismiss] = useState(false);
	if (!repo) return null;
	if (repo.state === "unavailable")
		return active && <p>历史不可用，请检查项目根目录的 Git 仓库与忽略规则。</p>;
	const missing = repo.state === "missing";
	if (missing ? later && !active : !active || !repo.needsIgnore) return null;
	return (
		<div className="setup">
			<strong>{missing ? "启用项目历史？" : "补齐忽略规则"}</strong>
			<p>
				{missing &&
					"在项目目录创建 Git 仓库，记录未忽略的文件和 .leaf 元数据。"}
				更新 .gitignore，排除缓存和编译产物。
			</p>
			<div className="actions">
				<button type="button" disabled={!!busy} onClick={history.enable}>
					{busy ? busy : missing ? "启用历史" : "更新规则"}
				</button>
				{missing && !active && (
					<button type="button" disabled={!!busy} onClick={() => dismiss(true)}>
						暂不
					</button>
				)}
			</div>
			{error && <p role="alert">{error}</p>}
		</div>
	);
}

export function Sidebar({ workspace }: { workspace: WorkspaceView }) {
	const { history, agent } = workspace;
	const chat = useStore(agent.state, (s) => s.active);
	const { active, repository: repo, backgroundError } = useStore(history.state);
	return (
		<nav
			className={active ? "show-history" : chat ? "show-agent" : ""}
			aria-label="项目侧栏"
		>
			<div className="sidebar-tabs">
				{["项目文件", "历史", "Agent"].map((label, i) => (
					<button
						key={label}
						type="button"
						aria-pressed={(active ? 1 : chat ? 2 : 0) === i}
						onClick={() => {
							agent.show(i === 2);
							if (i !== 2) history.show(i === 1);
						}}
					>
						{label}
					</button>
				))}
			</div>
			<Setup history={history} />
			{!active && chat && <AgentPanel agent={agent} />}
			{!active && !chat && <BilingualPanel ui={workspace.bilingual} />}
			{!active && !chat && <FileTree workspace={workspace} />}
			{active && backgroundError && <p role="alert">{backgroundError}</p>}
			{active && !!repo?.oversized.length && (
				<p className="oversized">
					超过 50 MiB，未纳入历史
					<br />
					{repo.oversized.join("、")}
				</p>
			)}
			{active && repo?.state === "ready" && <HistoryPanel history={history} />}
		</nav>
	);
}
