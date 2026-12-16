import { useEffect, useState } from "react";
import { useStore } from "zustand";
import type { DocumentSession } from "./document.ts";
import { fileActions } from "./file-actions.ts";
import type { WorkspaceView } from "./store.ts";

type Menu = {
	x: number;
	y: number;
	actions: { label: string; run: () => void }[];
};
function selectionAt(e: MouseEvent, workspace: WorkspaceView) {
	if (!(e.target instanceof Element)) return;
	const shadow = workspace.bilingual.state.getState().shadow;
	const active = shadow?.view.dom.contains(e.target)
		? shadow
		: workspace.store.getState().active;
	const items = workspace.locations.state.getState().items;
	const selections = workspace.agent.selections;
	if (
		active?.view.dom.contains(e.target) &&
		active.path.toLowerCase().endsWith(".tex") &&
		!active.view.state.selection.main.empty
	) {
		const snapshot = active.view.state;
		return () => selections.editor(active, 0, snapshot);
	}
	if (items.length && e.target.closest(".inspector,.pages"))
		return () => selections.pdf(items, selections.cancel(), true);
}
function menuAt(e: MouseEvent, ws: WorkspaceView) {
	const path =
		e.target instanceof Element
			? e.target.closest<HTMLElement>("[data-file]")?.dataset.file
			: null;
	const entry = path && ws.store.getState().files.find((f) => f.path === path);
	if (entry) return fileActions(ws, entry);
	const run = selectionAt(e, ws);
	if (!run) return;
	const actions = [{ label: "添加到 Agent", run }];
	if (
		window.walnut &&
		e.target instanceof Element &&
		e.target.closest(".cm-content")
	) {
		for (const [label, command] of [
			["剪切", "cut"],
			["复制", "copy"],
			["粘贴", "paste"],
		] as const)
			actions.push({ label, run: () => window.walnut?.edit(command) });
	}
	return actions;
}
function bindEditor(
	active: DocumentSession,
	ws: WorkspaceView,
	options: { signal: AbortSignal },
) {
	const dom = active.view.dom;
	const selections = ws.agent.selections;
	dom.addEventListener(
		"mousedown",
		(e) => {
			if (e.button !== 0) return;
			selections.cancel();
			window.addEventListener(
				"mouseup",
				() => queueMicrotask(() => selections.editor(active, 0)),
				{ ...options, once: true, capture: true },
			);
		},
		options,
	);
	dom.addEventListener(
		"keyup",
		(e) => {
			if (
				!["Shift", "Meta", "Control"].includes(e.key) &&
				!active.view.state.selection.main.empty
			)
				selections.editor(active, 140);
		},
		options,
	);
}
function useSelection(
	workspace: WorkspaceView,
	open: (menu: Menu | null) => void,
) {
	const shadow = useStore(workspace.bilingual.state, (s) => s.shadow);
	const active = useStore(workspace.store, (s) => s.active);

	useEffect(() => {
		const abort = new AbortController();
		const options = { signal: abort.signal };
		if (active) bindEditor(active, workspace, options);
		if (shadow) bindEditor(shadow, workspace, options);
		document.addEventListener(
			"contextmenu",
			(e) => {
				const actions = menuAt(e, workspace);
				if (!actions) return open(null);
				e.preventDefault();
				open({
					x: Math.min(e.clientX, innerWidth - 145),
					y: Math.min(e.clientY, innerHeight - 40 * actions.length - 16),
					actions,
				});
			},
			options,
		);
		return () => abort.abort();
	}, [workspace, active, shadow, open]);
}

export function SelectionMenu({ workspace }: { workspace: WorkspaceView }) {
	const [menu, open] = useState<Menu | null>(null);
	useSelection(workspace, open);
	useEffect(() => {
		if (!menu) return;
		const abort = new AbortController();
		const close = () => open(null);
		const options = { signal: abort.signal };
		window.addEventListener("click", close, options);
		window.addEventListener("blur", close, options);
		window.addEventListener(
			"keydown",
			(e) => {
				if (e.key === "Escape") close();
			},
			options,
		);
		return () => abort.abort();
	}, [menu]);
	return (
		menu && (
			<div className="pin-selection" style={{ left: menu.x, top: menu.y }}>
				{menu.actions.map(({ label, run }) => (
					<button
						type="button"
						key={label}
						onMouseDown={(e) => e.preventDefault()}
						onClick={() => {
							open(null);
							run();
						}}
					>
						{label}
					</button>
				))}
			</div>
		)
	);
}
