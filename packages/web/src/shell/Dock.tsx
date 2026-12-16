import {
	DockviewReact,
	type IDockviewHeaderActionsProps,
	type IDockviewPanelHeaderProps,
} from "dockview-react";
import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { BilingualPanel, Progress } from "../bilingual.tsx";
import { Editor } from "../editor/Editor.tsx";
import { Comparison } from "../history.tsx";
import { PdfTools, Preview } from "../preview.tsx";
import { Sidebar } from "../sidebar.tsx";
import { Chat } from "../timeline.tsx";
import { bindFiles, ChatImage, FilePanel } from "./FilePanel.tsx";
import { restore } from "./layout.ts";
import { ScrollLocks } from "./ScrollLocks.tsx";
import { useStudio } from "./workspace.ts";
import "dockview-react/dist/styles/dockview.css";
import "./dock.css";

const components = {
	chat: Chat,
	attachment: ChatImage,
	side: () => <Sidebar workspace={useStudio().ws} />,
	source: FilePanel,
	file: FilePanel,
	zh: () => {
		const { ws } = useStudio();
		return (
			<div className="translation">
				<Progress ui={ws.bilingual} />
				<Editor chinese />
				<BilingualPanel ui={ws.bilingual} />
			</div>
		);
	},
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
function Tab({ api, params }: IDockviewPanelHeaderProps) {
	const path = params.path ?? (api.id === "source" ? "main.tex" : undefined);
	if (api.id === "side") return <SideTab />;
	const title = path?.split("/").at(-1) ?? api.title;
	return (
		<div className="tab" title={path ?? title}>
			<span aria-hidden="true" className="grab">
				⠿
			</span>
			{title}
			{(api.id === "diff" ||
				api.id === "chat" ||
				api.id.startsWith("attachment-") ||
				api.id.startsWith("file-")) && (
				<button
					type="button"
					aria-label={
						path
							? `关闭 ${title}`
							: api.id === "chat"
								? "关闭对话"
								: `关闭 ${title}`
					}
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
	const [ready, setReady] = useState(false);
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
				theme={{ name: "walnut", className: "walnut", gap: narrow ? 2 : 3 }}
				onReady={({ api }) => {
					studio.api = api;
					setReady(true);
					const unbind = bindFiles(api, studio.ws);
					const end = restore(api, studio.ws);
					dispose.current = () => {
						end();
						unbind();
					};
				}}
			/>
			{ready && <ScrollLocks />}
		</div>
	);
}
