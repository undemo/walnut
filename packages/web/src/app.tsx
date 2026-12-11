import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useStore } from "zustand";
import { FileTree } from "./files.tsx";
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
		<section>
			<h2>{active?.path ?? "源码"}</h2>
			<div className="editor" ref={parent} />
		</section>
	);
}
function pixelScale() {
	return Math.max(1, Math.min(3, Math.round(window.devicePixelRatio)));
}

// Moving a window between displays can change density without resizing its panels.
function observeDensity(onChange: () => void) {
	let query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
	function changed() {
		query.removeEventListener("change", changed);
		query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
		query.addEventListener("change", changed);
		onChange();
	}
	query.addEventListener("change", changed);
	return () => query.removeEventListener("change", changed);
}
function Preview({ workspace }: { workspace: WorkspaceView }) {
	const frame = useStore(workspace.store, (s) => s.frame);
	const scale = useSyncExternalStore(observeDensity, pixelScale);
	return (
		<section>
			<h2>
				PDF 预览 <small>{frame && `${frame.pages.length} 页`}</small>
			</h2>
			<div className="pages">
				{frame?.pages.map((p) => (
					<img
						key={p.index}
						data-page={p.index}
						src={workspace.rpc.pageUrl(p.hash, scale)}
						width={p.width}
						height={p.height}
						alt={`第 ${p.index} 页`}
						onLoad={() =>
							workspace.note(`PNG · 第 ${p.index} 页 · ${p.hash.slice(0, 8)}`)
						}
					/>
				))}
				{!frame && <p>正在编译…</p>}
			</div>
		</section>
	);
}
function Footer({ workspace }: { workspace: WorkspaceView }) {
	const state = useStore(workspace.store);
	return (
		<footer>
			<h2>
				诊断 <small>{state.frame?.diagnostics.length ?? 0}</small>
			</h2>
			{state.error && <p role="alert">{state.error}</p>}
			{state.frame?.diagnostics.map((d, i) => (
				<button
					type="button"
					key={`${d.raw}-${i}`}
					onClick={() => workspace.open(d.path, d.line)}
				>
					{d.path}:{d.line} · {d.message}
				</button>
			))}
			<details>
				<summary>调试记录</summary>
				<ol>
					{state.log.map((entry, i) => (
						<li key={`${entry}-${state.log.length - i}`}>{entry}</li>
					))}
				</ol>
			</details>
		</footer>
	);
}
export function App({ workspace }: { workspace: WorkspaceView }) {
	const state = useStore(workspace.store);
	return (
		<main>
			<header>
				<strong>小金 leaf</strong>
				<span>
					{state.frame ? `预览 #${state.frame.revision}` : "正在打开项目"}
				</span>
			</header>
			<div className="columns">
				<FileTree workspace={workspace} />
				<Editor workspace={workspace} />
				<Preview workspace={workspace} />
			</div>
			<Footer workspace={workspace} />
		</main>
	);
}
