import { useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { SelectionMenu } from "./agent-menu.tsx";
import { linkScroll } from "./bilingual-editor.ts";
import type { DocumentSession } from "./document.ts";
import { drop } from "./file-actions.ts";
import { Transfers } from "./files.tsx";
import { RestoreNotice } from "./history.tsx";
import { Inspector } from "./inspector.tsx";
import { highlight } from "./patch-marks.ts";
import { Preview } from "./preview.tsx";
import { Sidebar } from "./sidebar.tsx";
import type { WorkspaceView } from "./store.ts";

function useSave(active: DocumentSession | null, shadow?: DocumentSession) {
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
				await (shadow?.view.hasFocus ? shadow : active).save();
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
	}, [active, shadow]);
	return { status, show };
}

function SaveStatus({
	active,
	workspace,
}: {
	active: DocumentSession | null;
	workspace: WorkspaceView;
}) {
	const shadow = useStore(workspace.bilingual.state, (s) => s.shadow);
	const { status, show } = useSave(active, shadow);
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
	const split = useStore(workspace.bilingual.state, (s) => !!s.shadow);
	const active = useStore(workspace.store, (s) => s.active);
	return (
		<div className="pane-title">
			<h2>
				{split && <span className="lang">英文</span>}
				{active?.path ?? "源码"}
				<SaveStatus key={active?.path} active={active} workspace={workspace} />
			</h2>
		</div>
	);
}
function useMarks(
	workspace: WorkspaceView,
	doc: DocumentSession | undefined | null,
) {
	const items = useStore(workspace.agent.state, (s) =>
		s.active ? s.items : null,
	);
	useLayoutEffect(() => {
		if (doc) highlight(doc, items ?? []);
	}, [doc, items]);
}
function Shadow({ workspace }: { workspace: WorkspaceView }) {
	const { bilingual } = workspace;
	const en = useStore(workspace.store, (s) => s.active);
	const zh = useStore(bilingual.state, (s) => s.shadow);
	const host = useRef<HTMLDivElement>(null);
	useMarks(workspace, zh);
	useLayoutEffect(() => {
		if (!zh || !en || !host.current) return;
		host.current.replaceChildren(zh.view.dom);
		zh.view.requestMeasure();
		const off = linkScroll(
			zh,
			en,
			() => bilingual.state.getState().data,
			bilingual.select,
		);
		return () => {
			off();
			zh.view.dom.remove();
		};
	}, [zh, en, bilingual]);
	return zh ? (
		<section className="shadow" aria-label="中文影子文档">
			<div className="pane-title">
				<h2>
					<span className="lang">中文</span>联动编辑
				</h2>
			</div>
			<div className="editor" ref={host} {...drop(workspace, { editor: zh })} />
		</section>
	) : null;
}
function Editor({ workspace }: { workspace: WorkspaceView }) {
	const active = useStore(workspace.store, (s) => s.active);
	const parent = useRef<HTMLDivElement>(null);
	useMarks(workspace, active);
	useLayoutEffect(() => {
		if (!active || !parent.current) return;
		parent.current.replaceChildren(active.view.dom);
		active.view.requestMeasure();
		return () => active.view.dom.remove();
	}, [active]);
	return (
		<section
			className="original"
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
			<div
				className="editor"
				ref={parent}
				{...drop(workspace, { editor: active })}
			/>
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
function Diagnostics({ workspace }: { workspace: WorkspaceView }) {
	const data = useStore(workspace.store, (s) => s.frame?.diagnostics) ?? [];
	const errors = data.filter((d) => d.severity === "error"),
		warnings = data.filter((d) => d.severity === "warning");
	const entry = (d: (typeof data)[number], i: number) => (
		<button
			type="button"
			key={`${d.raw}-${i}`}
			className={d.severity}
			onClick={() => workspace.open(d.path, d.line)}
		>
			{d.path}:{d.line} · {d.message}
		</button>
	);
	return (
		<>
			<h2>
				诊断 <small>{errors.length}</small>
			</h2>
			{errors.map(entry)}
			{warnings.length > 0 && (
				<details className="warnings">
					<summary>排版提示 {warnings.length} 条</summary>
					{warnings.map(entry)}
				</details>
			)}
			{data.filter((d) => d.severity === "info").map(entry)}
		</>
	);
}
function Footer({ workspace }: { workspace: WorkspaceView }) {
	const error = useStore(workspace.store, (s) => s.error);
	const [debug, setDebug] = useState(false);
	return (
		<footer>
			<Diagnostics workspace={workspace} />
			{error && (
				<p role="alert">
					{error}
					<button
						type="button"
						onClick={() => workspace.store.setState({ error: "" })}
					>
						关闭
					</button>
				</p>
			)}
			<details onToggle={(e) => setDebug(e.currentTarget.open)}>
				<summary>调试记录</summary>
				{debug && <DebugLog workspace={workspace} />}
			</details>
		</footer>
	);
}
function Header({ workspace }: { workspace: WorkspaceView }) {
	const { bilingual } = workspace;
	const shown = useStore(bilingual.state, (s) => s.shown);
	const revision = useStore(workspace.store, (s) => s.frame?.revision);
	return (
		<header>
			<strong>小金 leaf</strong>
			<button
				type="button"
				className="dual-switch"
				aria-pressed={shown}
				onClick={bilingual.toggle}
			>
				双语
			</button>
			<RestoreNotice history={workspace.history} />
			<span>
				{revision !== undefined ? `预览 #${revision}` : "正在打开项目"}
			</span>
		</header>
	);
}
export function App({ workspace }: { workspace: WorkspaceView }) {
	const split = useStore(workspace.bilingual.state, (s) => !!s.shadow);
	const [compact, collapse] = useState(false);
	return (
		<main>
			<Header workspace={workspace} />
			<Transfers workspace={workspace} />
			<div
				className={
					split ? `columns split${compact ? " compact" : ""}` : "columns"
				}
			>
				{split && (
					<button
						type="button"
						className="collapse"
						aria-label={compact ? "展开侧栏" : "折叠侧栏"}
						onClick={() => collapse(!compact)}
					>
						{compact ? "›" : "‹"}
					</button>
				)}
				<Sidebar workspace={workspace} />
				<Shadow workspace={workspace} />
				<Editor workspace={workspace} />
				<Preview workspace={workspace} />
			</div>
			<Footer workspace={workspace} />
		</main>
	);
}
