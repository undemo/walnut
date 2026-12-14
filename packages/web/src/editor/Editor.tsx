import { Errors } from "./errors.tsx";
import "./view.css";
import "./themes.css";
import { useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";
import { linkScroll } from "../bilingual-editor.ts";
import type { DocumentSession } from "../document.ts";
import { drop } from "../file-actions.ts";
import { highlight } from "../patch-marks.ts";
import { useStudio } from "../shell/workspace.ts";
import type { WorkspaceView } from "../store.ts";
import { configureMath } from "./code.ts";
import { SelectionBar } from "./Selection.tsx";
import { Trial } from "./Trial.tsx";

function useMarks(
	workspace: WorkspaceView,
	doc: DocumentSession | undefined | null,
) {
	const items = useStore(workspace.agent.state, (s) => s.items);
	useLayoutEffect(() => {
		if (doc) highlight(doc, items);
	}, [doc, items]);
}

export function Editor({ chinese = false }: { chinese?: boolean }) {
	const studio = useStudio();
	const { ws, state } = studio;
	const trial = useStore(state, (s) => s.trial);
	const active = useStore(ws.store, (s) => s.active);
	const zh = useStore(ws.bilingual.state, (s) => s.shadow);
	const doc = chinese ? zh : active;
	const host = useHost(doc);
	const math = useStore(ws.prefs.state, (s) => s.math);
	useLayoutEffect(() => {
		if (doc) configureMath(doc.view, math);
	}, [doc, math]);
	useMarks(ws, doc);
	useLayoutEffect(() => {
		if (chinese && zh && active)
			return linkScroll(
				zh,
				active,
				() => ws.bilingual.state.getState().data,
				ws.bilingual.select,
			);
	}, [chinese, zh, active, ws]);
	return doc ? (
		<section
			data-path={doc.path}
			className={chinese ? "shadow" : "original"}
			aria-label={chinese ? "中文影子文档" : "英文源码"}
		>
			<div
				className="editor"
				ref={host}
				{...drop(ws, { editor: doc })}
				onMouseDownCapture={(e) => {
					if (
						!e.altKey ||
						e.button !== 0 ||
						e.shiftKey ||
						e.ctrlKey ||
						e.metaKey ||
						!(e.target instanceof Element && e.target.closest(".cm-line"))
					)
						return;
					const anchor = doc.view.posAtCoords({ x: e.clientX, y: e.clientY });
					if (anchor === null) return;
					e.preventDefault();
					e.stopPropagation();
					doc.view.focus();
					doc.view.dispatch({ selection: { anchor } });
					studio.run("forward");
				}}
			/>
			{!chinese && !trial && <Errors doc={doc} />}
			{trial ? (
				<Trial item={trial} chinese={chinese} doc={doc} />
			) : (
				<SelectionBar key={doc.path} doc={doc} />
			)}
		</section>
	) : chinese ? (
		<ChinesePlaceholder />
	) : (
		<p className="empty">walnut · 请选择文件</p>
	);
}

function ChinesePlaceholder() {
	const { ws } = useStudio();
	const { data, error } = useStore(ws.bilingual.state);
	if (error) return <p className="empty">{error}</p>;
	if (!data || data.shadow) return <p className="empty">正在读取中文稿…</p>;
	const path = data.pairedPath;
	return (
		<p className="empty">
			{path ? (
				<button type="button" onClick={() => ws.open(path)}>
					打开已有中文稿 · {path}
				</button>
			) : (
				"请在文件页开启双语初始化"
			)}
		</p>
	);
}

function useHost(doc: DocumentSession | null | undefined) {
	const host = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		if (!host.current || !doc) return;
		const { view } = doc;
		host.current.replaceChildren(view.dom);
		view.requestMeasure();
		return () => view.dom.remove();
	}, [doc]);
	return host;
}
