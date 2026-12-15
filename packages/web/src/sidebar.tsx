import { useState } from "react";
import { useStore } from "zustand";
import { drop } from "./file-actions.ts";
import { FileTree } from "./files.tsx";
import { HistoryPanel } from "./history.tsx";
import { Outline } from "./outline/Outline.tsx";
import type { WorkspaceView } from "./store.ts";
import "./history.css";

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
			{active && repository?.state === "unavailable" && <p>项目历史不可用</p>}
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
