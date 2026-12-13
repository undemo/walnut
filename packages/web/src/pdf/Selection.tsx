import { useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";
import { useStudio } from "../shell/workspace.ts";

function usePopup() {
	const { ws } = useStudio();
	const popup = useStore(ws.locations.state, (s) => s.popup);
	const bar = useRef<HTMLDivElement>(null);

	useLayoutEffect(() => {
		const el = bar.current;
		if (!popup || !el) return;
		const page = el.parentElement?.querySelector(
			`[data-sheet="${popup.page}"]`,
		);
		const box = el.parentElement?.getBoundingClientRect();
		if (!box || !page) return;
		const b = page.getBoundingClientRect();
		el.style.left = `${Math.max(
			4,
			Math.min(
				box.width - el.offsetWidth - 4,
				b.left - box.left + (popup.x * b.width) / 100 - el.offsetWidth / 2,
			),
		)}px`;
		el.style.top = `${Math.min(
			box.height - el.offsetHeight - 6,
			b.top - box.top + (popup.y * b.height) / 100 + 6,
		)}px`;
		const dismiss = () => ws.locations.state.setState({ popup: undefined });
		const click = (e: PointerEvent) => {
			if (!el.contains(e.target as Node)) dismiss();
		};
		document.addEventListener("pointerdown", click);
		page.parentElement?.addEventListener("scroll", dismiss);
		return () => {
			document.removeEventListener("pointerdown", click);
			page.parentElement?.removeEventListener("scroll", dismiss);
		};
	}, [popup, ws]);
	return bar;
}
export function PdfSelection() {
	const bar = usePopup();
	const { ws } = useStudio();
	const { items, message, popup } = useStore(ws.locations.state);
	const { selections } = ws.agent;
	if (message)
		return (
			<output className="pdf-note" key={message}>
				{message}
			</output>
		);
	const first = items[0];
	if (!popup || !first) return null;
	return (
		<div className="micro" ref={bar}>
			<button
				type="button"
				onClick={() => {
					ws.locations.cancel();
					ws.agent.show(true);
				}}
			>
				问 Agent
			</button>
			<button type="button" onClick={() => ws.locations.show(first)}>
				跳源码
			</button>
			<button
				type="button"
				onClick={() => {
					selections.pdf(items, selections.cancel(), true);
					ws.locations.cancel();
				}}
			>
				固定到 Agent
			</button>
		</div>
	);
}
