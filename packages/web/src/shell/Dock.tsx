import {
	DockviewReact,
	type IDockviewHeaderActionsProps,
	type IDockviewPanelHeaderProps,
} from "dockview-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { Editor } from "../editor/Editor.tsx";
import { Comparison } from "../history.tsx";
import { PdfTools, Preview } from "../preview.tsx";
import { Sidebar } from "../sidebar.tsx";
import { Chat } from "../timeline.tsx";
import { restore } from "./layout.ts";
import { useStudio } from "./workspace.ts";
import "dockview-react/dist/styles/dockview.css";
import "./dock.css";

const components = {
	chat: Chat,
	side: () => <Sidebar workspace={useStudio().ws} />,
	source: () => <Editor />,
	zh: () => <Editor chinese />,
	pdf: () => <Preview workspace={useStudio().ws} />,
	diff: () => <Comparison history={useStudio().ws.history} />,
};
function SideTab() {
	const { ws } = useStudio();
	const active = useStore(ws.history.state, (s) => s.active);
	return (
		<div className="side-tabs">
			{["文件", "历史"].map((name, i) => (
				<button
					type="button"
					key={name}
					aria-pressed={active === Boolean(i)}
					onClick={() => ws.history.show(i === 1)}
				>
					{name}
				</button>
			))}
		</div>
	);
}
function Tab({ api }: IDockviewPanelHeaderProps) {
	const { ws } = useStudio();
	const path = useStore(ws.store, (s) => s.active?.path);
	if (api.id === "side") return <SideTab />;
	const title = api.id === "source" ? (path ?? "源码") : api.title;
	return (
		<div className="tab" title={api.id === "source" ? path : title}>
			<span aria-hidden="true" className="grab">
				⠿
			</span>
			{title}
			{(api.id === "diff" || api.id === "chat") && (
				<button
					type="button"
					aria-label={api.id === "chat" ? "关闭对话" : "关闭差异"}
					onClick={() => api.close()}
				>
					×
				</button>
			)}
		</div>
	);
}
function WindowGlyph({ floating = false }: { floating?: boolean }) {
	return (
		<svg
			width="15"
			height="15"
			viewBox="0 0 18 18"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.4"
			aria-hidden="true"
		>
			{floating ? (
				<>
					<rect x="6" y="2" width="10" height="10" rx="2" />
					<path d="M3 6H2v10h10v-2" />
				</>
			) : (
				<path d="M2 7V2h5m4 0h5v5m0 4v5h-5m-4 0H2v-5" />
			)}
		</svg>
	);
}
function Actions({
	api,
	containerApi,
	group,
	activePanel,
}: IDockviewHeaderActionsProps) {
	const [max, set] = useState(api.isMaximized());
	useEffect(() => {
		const sub = containerApi.onDidMaximizedGroupChange(() =>
			set(api.isMaximized()),
		);
		return () => sub.dispose();
	}, [api, containerApi]);
	return (
		<div className="panel-tools">
			{activePanel?.id === "pdf" && <PdfTools />}
			{api.location.type === "grid" && (
				<div className="window-actions">
					{!max && (
						<button
							type="button"
							title="浮动"
							onClick={() => containerApi.addFloatingGroup(group)}
						>
							<WindowGlyph floating />
						</button>
					)}
					<button
						type="button"
						title={max ? "还原" : "最大化"}
						onClick={() => (max ? api.exitMaximized() : api.maximize())}
					>
						{max ? "还原" : <WindowGlyph />}
					</button>
				</div>
			)}
		</div>
	);
}
export function Dock() {
	const studio = useStudio();
	const dispose = useRef<() => void>(undefined);
	const [narrow, set] = useState(innerWidth <= 1320);
	useEffect(() => {
		const media = matchMedia("(max-width:1320px)");
		const change = () => set(media.matches);
		media.addEventListener("change", change);
		return () => {
			dispose.current?.();
			media.removeEventListener("change", change);
		};
	}, []);
	return (
		<div className="dock">
			<DockviewReact
				components={components}
				defaultTabComponent={Tab}
				rightHeaderActionsComponent={Actions}
				dndStrategy="html5"
				defaultRenderer="always"
				theme={{ name: "walnut", className: "walnut", gap: narrow ? 6 : 9 }}
				onReady={({ api }) => {
					studio.api = api;
					dispose.current = restore(api, studio.ws);
				}}
			/>
		</div>
	);
}
