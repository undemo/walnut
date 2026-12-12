import { useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { FileTree } from "./files.tsx";
import { Inspector } from "./inspector.tsx";
import { Preview } from "./preview.tsx";
import type { WorkspaceView } from "./store.ts";

function Editor({ workspace }: { workspace: WorkspaceView }) {
	const active = useStore(workspace.store, (s) => s.active);
	const parent = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (!active || !parent.current) return;
		parent.current.replaceChildren(active.view.dom);
		active.view.requestMeasure();
		return () => active.view.dom.remove();
	}, [active]);
	return (
		<section
			onKeyDownCapture={(e) => {
				if (
					e.altKey &&
					e.key === "Enter" &&
					!e.repeat &&
					active?.view.dom.contains(e.target as Node)
				) {
					e.preventDefault();
					e.stopPropagation();
					workspace.locations.forward();
				}
			}}
		>
			<div className="pane-title">
				<h2>{active?.path ?? "源码"}</h2>
			</div>
			<div className="editor" ref={parent} />
			<Inspector workspace={workspace} />
		</section>
	);
}
function DebugLog({ workspace }: { workspace: WorkspaceView }) {
	const entries = useStore(workspace.store, (s) => s.log);
	return (
		<ol>
			{entries.map((entry, i) => (
				<li key={`${entry}-${entries.length - i}`}>{entry}</li>
			))}
		</ol>
	);
}
function Footer({ workspace }: { workspace: WorkspaceView }) {
	const error = useStore(workspace.store, (s) => s.error);
	const diagnostics = useStore(workspace.store, (s) => s.frame?.diagnostics);
	const [debug, setDebug] = useState(false);
	return (
		<footer>
			<h2>
				诊断 <small>{diagnostics?.length ?? 0}</small>
			</h2>
			{error && <p role="alert">{error}</p>}
			{diagnostics?.map((d, i) => (
				<button
					type="button"
					key={`${d.raw}-${i}`}
					onClick={() => workspace.open(d.path, d.line)}
				>
					{d.path}:{d.line} · {d.message}
				</button>
			))}
			<details onToggle={(e) => setDebug(e.currentTarget.open)}>
				<summary>调试记录</summary>
				{debug && <DebugLog workspace={workspace} />}
			</details>
		</footer>
	);
}
function Header({ workspace }: { workspace: WorkspaceView }) {
	const revision = useStore(workspace.store, (s) => s.frame?.revision);
	return (
		<header>
			<strong>小金 leaf</strong>
			<span>
				{revision !== undefined ? `预览 #${revision}` : "正在打开项目"}
			</span>
		</header>
	);
}
export function App({ workspace }: { workspace: WorkspaceView }) {
	return (
		<main>
			<Header workspace={workspace} />
			<div className="columns">
				<FileTree workspace={workspace} />
				<Editor workspace={workspace} />
				<Preview workspace={workspace} />
			</div>
			<Footer workspace={workspace} />
		</main>
	);
}
