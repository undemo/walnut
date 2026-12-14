import type { DockviewApi, SerializedDockview } from "dockview-react";
import type { WorkspaceView } from "../store.ts";
export const presets = {
	classic: "经典三栏",
	vertical: "源码与 PDF 上下",
	bilingual: "双语四栏",
	focus: "专注写作",
	reset: "重置布局",
};
export type Preset = keyof typeof presets;
const sideWidth = () =>
	Number.parseFloat(
		getComputedStyle(document.documentElement).getPropertyValue("--side-w"),
	);
export function toggleSide(api: DockviewApi) {
	const panel = api.getPanel("side");
	if (!panel) {
		api.addPanel({
			id: "side",
			component: "side",
			title: "文件",
			position: { direction: "left" },
			initialWidth: sideWidth(),
		});
		return;
	}
	const group = panel.group;
	if (group.panels.length > 1) {
		panel.api.close();
		return;
	}
	group.api.setVisible(!group.api.isVisible);
}
function shadow(api: DockviewApi, shown: boolean) {
	const panel = api.getPanel("zh");
	if (!shown) panel?.api.close();
	else if (!panel)
		api.addPanel({
			id: "zh",
			component: "zh",
			title: "中文 · 联动编辑",
			position: { direction: "left", referencePanel: "source" },
		});
}
export function arrange(api: DockviewApi, ws: WorkspaceView, key: Preset) {
	api.clear();
	const dual = key === "bilingual";
	if (dual !== ws.bilingual.state.getState().shown) ws.bilingual.toggle();
	api.addPanel({ id: "source", component: "source", title: "源码" });
	if (key === "focus") return;
	if (dual) shadow(api, true);
	api.addPanel({
		id: "pdf",
		component: "pdf",
		title: "PDF",
		position: {
			referencePanel: "source",
			direction: key === "vertical" ? "below" : "right",
		},
	});
	toggleSide(api);
	if (key !== "vertical")
		api.getPanel("pdf")?.api.setSize({
			width: Math.round(
				(api.width -
					sideWidth() -
					(dual ? 3 : 2) *
						Number.parseFloat(
							getComputedStyle(document.documentElement).getPropertyValue(
								"--dock-gap",
							),
						)) /
					(dual ? 3 : 2),
			),
		});
	api.getPanel("source")?.api.setActive();
}
export function restore(api: DockviewApi, ws: WorkspaceView) {
	const key = `walnut.layout.${ws.storageId}`;
	const raw = localStorage.getItem(key);
	if (raw) {
		try {
			const saved: SerializedDockview = JSON.parse(raw);
			api.fromJSON(saved);
			if (localStorage.getItem(`${key}.history`) === "true")
				ws.history.show(true);
			if (api.getPanel("zh") && !ws.bilingual.state.getState().shown)
				ws.bilingual.toggle();
		} catch {
			arrange(api, ws, "classic");
		}
	} else arrange(api, ws, ws.prefs.state.getState().layout);
	const off = ws.bilingual.state.subscribe((s, prev) => {
		if (s.shown !== prev.shown && api.getPanel("source")) {
			shadow(api, s.shown);
			if (s.shown && !api.getPanel("side")?.group.api.isVisible)
				toggleSide(api);
		}
	});
	const save = () => localStorage.setItem(key, JSON.stringify(api.toJSON()));
	const side = ws.history.state.subscribe((s, previous) => {
		if (s.active !== previous.active)
			localStorage.setItem(`${key}.history`, String(s.active));
	});
	const sub = api.onDidLayoutChange(save);
	window.addEventListener("pagehide", save);
	return () => {
		side();
		off();
		sub.dispose();
		window.removeEventListener("pagehide", save);
	};
}
