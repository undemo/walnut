import { EditorView } from "@codemirror/view";
import type { PatchView } from "@leaf/protocol";
import { useEffect, useLayoutEffect } from "react";
import { useStore } from "zustand";
import type { DocumentSession } from "../document.ts";
import { TextDiff } from "../history-diff.tsx";
import { label } from "../shell/keys.ts";
import { type Studio, useStudio } from "../shell/workspace.ts";
import { Inline } from "./Inline.tsx";

export async function readProposal(studio: Studio, item: PatchView) {
	const { ws } = studio;
	await ws.settle();
	await ws.open(item.patch.anchor.path);
	const { id } = ws.agent.state.getState();
	if (!id) return;
	const { items } = await ws.rpc.call("patch.list", { sessionId: id });
	if (id !== ws.agent.state.getState().id) return;
	ws.agent.state.setState({ items });
	const fresh = items.find((i) => i.patch.id === item.patch.id);
	const doc = ws.store.getState().active;
	if (
		!fresh?.location ||
		fresh.patch.status !== "proposed" ||
		!doc?.synced ||
		doc.path !== item.patch.anchor.path ||
		doc.version !== fresh.location.version
	) {
		ws.agent.state.setState({
			error: "原文已变化，无法原位试读。请核对提案。",
		});
		return;
	}
	if (fresh.zhLocation && !ws.bilingual.state.getState().shown)
		ws.bilingual.toggle();
	ws.agent.show(false);
	studio.state.setState({ trial: fresh, original: false });
}

function Actions() {
	const studio = useStudio();
	const keys = useStore(studio.prefs.state, (s) => s.keys);
	return (
		<div className="trial-actions">
			<small>按住 {label("original", keys)} 对照原文</small>
			{(["accept", "reject", "close"] as const).map((id, i) => (
				<button
					className={id}
					type="button"
					key={id}
					onClick={() => studio.run(id)}
				>
					{["接受", "拒绝", "稍后"][i]} <kbd>{label(id, keys)}</kbd>
				</button>
			))}
		</div>
	);
}
export function useTrial() {
	const { state, ws } = useStudio();
	const trial = useStore(state, (s) => s.trial);
	const doc = useStore(ws.store, (s) => s.active);
	const version = useStore(ws.store, (s) => s.currentVersion);
	const items = useStore(ws.agent.state, (s) => s.items);
	const shadowVersion = useStore(
		ws.bilingual.state,
		(s) => s.data?.shadow?.version,
	);
	useEffect(() => {
		if (!trial) return;
		if (
			trial.patch.anchor.path !== doc?.path ||
			version !== trial.location?.version ||
			(trial.zhLocation &&
				shadowVersion !== undefined &&
				trial.zhLocation.version !== shadowVersion) ||
			!items.some(
				(i) => i.patch.id === trial.patch.id && i.patch.status === "proposed",
			)
		)
			state.setState({ trial: null, original: false });
	}, [items, doc, trial, version, state, shadowVersion]);
}
function useTarget(
	doc: DocumentSession,
	location: PatchView["location"],
	chinese: boolean,
) {
	useLayoutEffect(() => {
		if (!location || doc.version !== location.version) return;
		const { view } = doc;
		view.dispatch({
			effects: EditorView.scrollIntoView(location.range.from, { y: "center" }),
		});
		const id = requestAnimationFrame(() => {
			const el = view.dom.querySelector<HTMLElement>(".trial");
			if (!chinese) el?.focus({ preventScroll: true });
		});
		return () => {
			cancelAnimationFrame(id);
			if (
				!chinese &&
				view.dom.querySelector(".trial")?.contains(document.activeElement)
			)
				view.focus();
		};
	}, [doc, location, chinese]);
}
type Props = { doc: DocumentSession; item: PatchView; chinese: boolean };
export function Trial({ doc, item, chinese }: Props) {
	const { state } = useStudio();
	const original = useStore(state, (s) => s.original);
	const { patch } = item;
	const location = chinese ? item.zhLocation : item.location;
	const change = chinese && patch.origin === "agent" ? patch.zh : patch;
	useTarget(doc, location, chinese);
	if (!location || !change || location.version !== doc.version || !doc.synced)
		return null;
	return (
		<Inline doc={doc} {...location.range}>
			<div tabIndex={-1} className="trial">
				<small>{chinese ? "双语联改 · 中文侧" : "试读 · PDF 仍为原稿"}</small>
				{original ? (
					<pre>{change.before}</pre>
				) : (
					<TextDiff
						before={change.before}
						after={change.after}
						labels={["原文", "建议"]}
					/>
				)}
				{!chinese && <Actions />}
			</div>
		</Inline>
	);
}
