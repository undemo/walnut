import { LibraryClient } from "@leaf/protocol";
import { useEffect, useRef } from "react";
import { useStore } from "zustand";
import { RestoreNotice } from "../history.tsx";
import { label } from "./keys.ts";
import { type Preset, presets } from "./layout.ts";
import { useStudio } from "./workspace.ts";

function Frame({ split = false }: { split?: boolean }) {
	return (
		<svg
			width="18"
			height="18"
			viewBox="0 0 20 20"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.6"
			aria-hidden="true"
		>
			<rect x="2" y="3" width="16" height="14" rx="2" />
			<path d={split ? "M8 3v14m0-7h10" : "M8 3v14"} />
		</svg>
	);
}
export function Gear() {
	return (
		<svg
			width="20"
			height="20"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.9"
			strokeLinejoin="round"
			aria-hidden="true"
		>
			<path d="M10 2h4l.6 2.6 2.1 1.2 2.6-.7 2 3.5-1.9 1.9v3l1.9 1.9-2 3.5-2.6-.7-2.1 1.2L14 22h-4l-.6-2.6-2.1-1.2-2.6.7-2-3.5 1.9-1.9v-3L2.7 8.6l2-3.5 2.6.7 2.1-1.2Z" />
			<circle cx="12" cy="12" r="3.4" />
		</svg>
	);
}
function Notice() {
	const studio = useStudio();
	const notice = useStore(studio.state, (s) => s.notice);
	useEffect(() => {
		if (!notice) return;
		const timer = setTimeout(() => studio.state.setState({ notice: "" }), 2000);
		return () => clearTimeout(timer);
	}, [notice, studio]);
	return notice && <output>{notice}</output>;
}
function LayoutMenu() {
	const studio = useStudio();
	const visible = useStore(studio.state, (s) => s.overlay === "layout");
	const root = useRef<HTMLDivElement>(null);
	useEffect(() => {
		if (!visible) return;
		const close = (e: PointerEvent) => {
			if (!root.current?.contains(e.target as Node)) studio.open(null);
		};
		document.addEventListener("pointerdown", close);
		return () => document.removeEventListener("pointerdown", close);
	}, [visible, studio]);
	return (
		<div className="layout-wrap" ref={root}>
			<button
				type="button"
				title="布局预设"
				aria-expanded={visible}
				onClick={() => studio.open(visible ? null : "layout")}
			>
				<Frame split />
			</button>
			{visible && (
				<div className="layout-menu">
					{Object.entries(presets).map(([key, name]) => (
						<button
							type="button"
							key={key}
							onClick={() => studio.layout(key as Preset)}
						>
							{name}
						</button>
					))}
				</div>
			)}
		</div>
	);
}
function DocumentTitle() {
	const studio = useStudio();
	const { ws } = studio;
	const path = useStore(ws.store, (s) => s.active?.path);
	const keys = useStore(studio.prefs.state, (s) => s.keys);
	return (
		<div>
			<button
				type="button"
				className="doc-trigger"
				title={`命令面板 ${label("palette", keys)}`}
				onClick={() => studio.open("palette")}
			>
				{path ?? "walnut"}
			</button>
			<RestoreNotice history={ws.history} />
		</div>
	);
}
function Brand() {
	const { ws } = useStudio();
	if (!ws.rpc.address.searchParams.has("project"))
		return <span className="brand">walnut</span>;
	const home = async () => {
		await ws.settle();
		await Promise.all([
			ws.store.getState().active?.save(),
			ws.bilingual.state.getState().shadow?.save(),
		]);
		location.assign(new LibraryClient(ws.rpc.address).home);
	};
	return (
		<button
			type="button"
			className="brand"
			aria-label="返回项目主页"
			title="返回项目主页"
			onClick={() => home().catch(ws.fault)}
		>
			<svg
				aria-hidden="true"
				width="16"
				height="16"
				viewBox="0 0 20 20"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinejoin="round"
			>
				<path d="M2 9 10 2l8 7v8h-6v-5H8v5H2Z" />
			</svg>
			walnut
		</button>
	);
}
export function Topbar() {
	const studio = useStudio();
	const { ws } = studio;

	const issue = useStore(ws.tex, (s) => s.issue);
	const dual = useStore(ws.bilingual.state, (s) => s.shown);

	return (
		<header className="topbar">
			<div>
				<button
					type="button"
					title="切换侧栏"
					onClick={() => studio.run("sidebar")}
				>
					<Frame />
				</button>
				<Brand />
				<Notice />
			</div>
			<DocumentTitle />
			<div>
				<button type="button" aria-pressed={dual} onClick={ws.bilingual.toggle}>
					双语
				</button>
				<LayoutMenu />
				<button
					type="button"
					title="设置"
					className={issue ? "tex-dot" : undefined}
					onClick={() => studio.open("settings")}
				>
					<Gear />
				</button>
			</div>
		</header>
	);
}
