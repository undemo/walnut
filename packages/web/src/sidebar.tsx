import { useState } from "react";
import { useStore } from "zustand";
import { BilingualPanel } from "./bilingual.tsx";
import { drop } from "./file-actions.ts";
import { FileTree } from "./files.tsx";
import { HistoryPanel } from "./history.tsx";
import type { HistoryView } from "./history-view.ts";
import { Outline } from "./outline/Outline.tsx";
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

function Files({ workspace }: { workspace: WorkspaceView }) {
	const key = `walnut.split.${workspace.storageId}`;
	const [ratio, resize] = useState(
		() => Number(localStorage.getItem(key)) || 50,
	);
	return (
		<div
			className="split"
			style={{
				gridTemplateRows: `minmax(0,${ratio}fr) var(--dock-gap) minmax(0,${100 - ratio}fr)`,
			}}
		>
			<div className="tree" {...drop(workspace, { dir: "" })}>
				<BilingualPanel ui={workspace.bilingual} />
				<FileTree workspace={workspace} />
			</div>
			<button
				type="button"
				className="divider"
				aria-label="调整文件树高度"
				onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)}
				onPointerMove={(e) => {
					if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
					const bounds = e.currentTarget.parentElement?.getBoundingClientRect();
					if (bounds)
						resize(
							Math.min(
								85,
								Math.max(18, (100 * (e.clientY - bounds.top)) / bounds.height),
							),
						);
				}}
				onLostPointerCapture={() => localStorage.setItem(key, String(ratio))}
			/>
			<Outline />
		</div>
	);
}
export function Sidebar({ workspace }: { workspace: WorkspaceView }) {
	const { history } = workspace;
	const { active, repository, backgroundError } = useStore(history.state);
	return (
		<nav aria-label="项目侧栏">
			<Setup history={history} />
			<div hidden={active} className="files">
				<Files workspace={workspace} />
			</div>
			{active && backgroundError && <p role="alert">{backgroundError}</p>}
			{active && !!repository?.oversized.length && (
				<p className="oversized">
					超过 50 MiB，未纳入历史
					<br />
					{repository.oversized.join("、")}
				</p>
			)}
			{active && <HistoryPanel history={history} />}
		</nav>
	);
}
