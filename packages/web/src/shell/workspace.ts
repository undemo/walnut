import type { Diagnostic, PatchView } from "@leaf/protocol";
import type { DockviewApi } from "dockview-react";
import { createContext, use } from "react";
import { createStore } from "zustand/vanilla";
import { toggleSeam, zoom } from "../pdf/navigation.ts";
import type { WorkspaceView } from "../store.ts";
import { binding, type Command, combination, commands } from "./keys.ts";
import { arrange, type Preset, toggleSide } from "./layout.ts";

type Overlay =
	| "palette"
	| "resources"
	| "settings"
	| "models"
	| "layout"
	| null;
interface UI {
	overlay: Overlay;
	notice: string;
	chat: boolean;
	milestone: boolean;
	page: number;
	zoom: number;
	fit: boolean;
	seam: number;
	paused: boolean;
	trial: PatchView | null;
	original: boolean;
	errors: Diagnostic[];
	explained: Diagnostic | null;
}
export class Studio {
	get prefs() {
		return this.ws.prefs;
	}
	readonly state = createStore<UI>(() => ({
		overlay: null,
		notice: "",
		chat: false,
		milestone: false,
		page: 1,
		zoom: 100,
		fit: true,
		seam: 0,
		paused: false,
		trial: null,
		original: false,
		errors: [],
		explained: null,
	}));
	api!: DockviewApi;
	constructor(readonly ws: WorkspaceView) {}
	open = (overlay: Overlay) => this.state.setState({ overlay });
	layout = (key: Preset) => {
		this.open(null);
		this.state.setState({ page: 1 });
		if (key === "reset") {
			localStorage.removeItem(`walnut.split.${this.ws.storageId}`);
			this.ws.history.show(false);
		}
		arrange(this.api, this.ws, key);
	};
	reveal = (id: string) => this.api.getPanel(id)?.api.setActive();
	milestone = () => {
		this.open(null);
		if (!this.api.getPanel("side")?.group.api.isVisible) toggleSide(this.api);
		this.reveal("side");
		this.ws.history.show(true);
		this.state.setState({ milestone: true });
	};
	compare = (id: "diff" | "chat" = "diff") => {
		if (!this.api.getPanel(id))
			this.api.addPanel({
				id,
				component: id,
				title: id === "diff" ? "版本差异" : "Agent 对话",
				position: { referencePanel: "source", direction: "within" },
			});
		this.reveal(id);
	};
	private save = async () => {
		const shadow = this.ws.bilingual.state.getState().shadow;
		const doc = shadow?.view.hasFocus
			? shadow
			: this.ws.store.getState().active;
		if (!doc) return;
		try {
			await doc.save();
			this.state.setState({ notice: "已保存" });
		} catch (e) {
			this.ws.fault(`保存失败 · ${String(e)}`);
		}
	};
	private close() {
		const { overlay, trial, explained, seam } = this.state.getState();
		if (overlay) this.open(null);
		else if (this.ws.agent.state.getState().active) this.ws.agent.show(false);
		else if (trial) this.state.setState({ trial: null, original: false });
		else if (explained) this.state.setState({ explained: null });
		else if (seam) toggleSeam(this);
	}
	private review(id: "accept" | "reject" | "original") {
		const { trial } = this.state.getState();
		if (!trial) return;
		if (id === "original") return this.state.setState({ original: true });
		this.state.setState({ trial: null, original: false });
		this.ws.agent.review(id, trial.patch.id);
	}
	private explain() {
		const { errors, explained } = this.state.getState();
		const i = explained ? errors.indexOf(explained) + 1 : 0;
		const next = errors[i % errors.length];
		if (next) {
			this.state.setState({ explained: next });
			void this.ws.open(next.path, next.line);
		}
	}
	private ask() {
		const { agent, bilingual, store } = this.ws;
		const { shadow, data } = bilingual.state.getState();
		const doc = shadow?.view.hasFocus ? shadow : store.getState().active;
		if (doc?.view.hasFocus && doc.view.state.selection.main.empty)
			agent.selections.atCursor(doc, doc === shadow ? data?.path : undefined);
		this.open(null);
		agent.show(true);
		document.querySelector<HTMLTextAreaElement>(".agent textarea")?.focus();
	}
	private forward() {
		const { ws } = this;
		this.reveal("pdf");
		this.state.setState({ paused: false, seam: 0 });
		const { active } = ws.store.getState();
		const { shadow, data } = ws.bilingual.state.getState();
		if (shadow?.view.hasFocus && active) {
			const pos = shadow.view.state.selection.main.head;
			const row = data?.entries.find(
				(e) => e.zh && e.zh.range.from <= pos && e.zh.range.to >= pos,
			);
			if (row?.en) active.select(row.en.range.from, row.en.range.from);
		}
		ws.locations.forward();
	}
	run = (id: Command) => {
		switch (id) {
			case "agent":
				return this.ask();
			case "palette":
			case "settings":
				return this.open(id);
			case "sidebar":
				return toggleSide(this.api);
			case "save":
				return void this.save();
			case "forward":
				return this.forward();
			case "error":
				return this.explain();
			case "close":
				return this.close();
			case "original":
			case "accept":
			case "reject":
				return this.review(id);
			case "seam":
				return toggleSeam(this);
			case "zoomIn":
			case "zoomOut":
			case "resetZoom":
				return zoom(this, id);
		}
	};
	release = (e: KeyboardEvent | FocusEvent) => {
		if (
			this.state.getState().original &&
			(!(e instanceof KeyboardEvent) ||
				combination(e) ===
					binding("original", this.prefs.state.getState().keys))
		)
			this.state.setState({ original: false });
	};
	keyboard = (e: KeyboardEvent) => {
		if (
			e.target instanceof Element &&
			e.target.closest('.action-dialog, [data-recording="true"]')
		)
			return;
		const key = combination(e);
		const { keys } = this.prefs.state.getState();
		const id = commands.find((c) => binding(c, keys) === key);
		if (!id || e.defaultPrevented) return;
		const { overlay, trial, explained, seam } = this.state.getState();
		const target = e.target instanceof Element ? e.target : null;
		const agent = this.ws.agent.state.getState().active;
		if (id === "close" && target?.closest("dialog dialog")) return;
		if (id === "close" && !overlay && !agent && !trial && !explained && !seam)
			return;
		if (
			["original", "accept", "reject"].includes(id) &&
			(!trial || agent || target?.closest("input,textarea,select"))
		)
			return;
		if (
			["seam", "zoomIn", "zoomOut", "resetZoom"].includes(id) &&
			!target?.closest(".pdf,.pdf-tools")
		)
			return;
		if (id === "forward" && !target?.closest(".editor,.pdf,.pdf-tools")) return;
		if (overlay && id !== "close" && id !== "palette" && id !== "settings")
			return;
		e.stopPropagation();
		e.preventDefault();
		if (!e.repeat) this.run(id);
	};
}
export const StudioContext = createContext<Studio | null>(null);
export function useStudio() {
	const value = use(StudioContext);
	if (!value) throw Error("工作区尚未就绪");
	return value;
}
