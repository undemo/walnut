import { Errors } from "./errors.tsx";
import "./view.css";
import "./themes.css";
import { useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";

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

export function Editor({
	chinese = false,
	source,
}: {
	chinese?: boolean;
	source?: DocumentSession;
}) {
	const studio = useStudio();
	const { ws, state } = studio;
	const trial = useStore(state, (s) => s.trial);
	const active = useStore(ws.store, (s) => s.active);
	const zh = useStore(ws.bilingual.state, (s) => s.shadow);
	const doc = chinese ? zh : source;
	const visible = chinese || active === doc;
	const host = useHost(doc);
	const math = useStore(ws.prefs.state, (s) => s.math);
	useLayoutEffect(() => {
		if (doc) configureMath(doc.view, math);
	}, [doc, math]);
	useMarks(ws, doc);

	return doc ? (
		<section
			data-path={doc.path}
			className={chinese ? "shadow" : "original"}
			aria-label={chinese ? "译稿" : "原稿"}
		>
			<fieldset
				className="editor"
				ref={host}
				onFocusCapture={() => {
					if (!chinese && doc !== active) ws.activate(doc, false);
				}}
				onKeyUp={() => ws.bilingual.select(chinese ? "zh" : "en")}
				onPointerUp={() => ws.bilingual.select(chinese ? "zh" : "en")}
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
			{visible && !chinese && !trial && <Errors doc={doc} />}
			{visible &&
				(trial ? (
					<Trial item={trial} chinese={chinese} doc={doc} />
				) : (
					<SelectionBar key={doc.path} doc={doc} />
				))}
		</section>
	) : chinese ? (
		<ChinesePlaceholder />
	) : (
		<p className="empty">walnut · 请选择文件</p>
	);
}

function ChinesePlaceholder() {
	const { ws } = useStudio();
	const data = useStore(ws.bilingual.state, (s) => s.data);
	return <p className="empty">{data?.pairedPath ? "当前文件没有译稿" : ""}</p>;
}

function useHost(doc: DocumentSession | null | undefined) {
	const host = useRef<HTMLFieldSetElement>(null);
	useLayoutEffect(() => {
		if (!host.current || !doc) return;
		return doc.mount(host.current);
	}, [doc]);
	return host;
}
