import { useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { SelectionMenu } from "./agent-menu.tsx";
import type { DocumentSession } from "./document.ts";
import { RestoreNotice } from "./history.tsx";
import { Inspector } from "./inspector.tsx";
import { highlight } from "./patch-marks.ts";
import { Preview } from "./preview.tsx";
import { Sidebar } from "./sidebar.tsx";
import type { WorkspaceView } from "./store.ts";

function useSave(active: DocumentSession | null) {
	const [status, show] = useState<{ id: number; error?: string }>();
	useLayoutEffect(() => {
		let latest = 0;
		const save = async (e: KeyboardEvent) => {
			if (
				!(e.metaKey || e.ctrlKey) ||
				e.altKey ||
				e.shiftKey ||
				e.key.toLowerCase() !== "s"
			)
				return;
			e.preventDefault();
			e.stopPropagation();
			if (!active || e.repeat) return;
			const id = ++latest;
			try {
				await active.save();
				if (id === latest) show({ id });
			} catch (error) {
				if (id === latest)
					show({
						id,
						error: error instanceof Error ? error.message : String(error),
					});
			}
		};
		window.addEventListener("keydown", save, true);
		return () => window.removeEventListener("keydown", save, true);
	}, [active]);
	return { status, show };
}

function SaveStatus({ active }: { active: DocumentSession | null }) {
	const { status, show } = useSave(active);
	if (!status) return null;
	if (status.error)
		return (
			<span className="save-error" role="alert">
				保存失败 · {status.error}
			</span>
		);
	return (
		<output
			key={status.id}
			className="save-success"
			onAnimationEnd={() => show(undefined)}
		>
			已保存
		</output>
	);
}

function EditorTitle({ workspace }: { workspace: WorkspaceView }) {
	const active = useStore(workspace.store, (s) => s.active);
	return (
		<div className="pane-title">
			<h2>
				{active?.path ?? "源码"}
				<SaveStatus key={active?.path} active={active} />
			</h2>
		</div>
	);
}
function Editor({ workspace }: { workspace: WorkspaceView }) {
	const active = useStore(workspace.store, (s) => s.active);
	const parent = useRef<HTMLDivElement>(null);
	const items = useStore(workspace.agent.state, (s) =>
		s.active ? s.items : null,
	);
	useLayoutEffect(() => {
		if (active) highlight(active, items ?? []);
	}, [active, items]);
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
			<EditorTitle workspace={workspace} />
			<div className="editor" ref={parent} />
			<Inspector workspace={workspace} />
			<SelectionMenu workspace={workspace} />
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
			<RestoreNotice history={workspace.history} />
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
				<Sidebar workspace={workspace} />
				<Editor workspace={workspace} />
				<Preview workspace={workspace} />
			</div>
			<Footer workspace={workspace} />
		</main>
	);
}
