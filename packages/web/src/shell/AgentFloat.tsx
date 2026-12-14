import { type PointerEvent, useLayoutEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { AgentPanel } from "../agent.tsx";
import { type FloatBox, widths } from "../settings/preferences.ts";
import { useStudio } from "./workspace.ts";

function constrain(box: FloatBox | null, size: keyof typeof widths) {
	const width = Math.min(innerWidth, box?.width ?? widths[size]);
	const height = Math.min(
		innerHeight,
		box?.height ?? Math.min(widths[size] + 135, innerHeight * 0.82),
	);
	return {
		width,
		height,
		left: Math.max(
			0,
			Math.min(innerWidth - width, box?.left ?? innerWidth * 0.24),
		),
		top: Math.max(
			0,
			Math.min(innerHeight - height, box?.top ?? innerHeight * 0.13),
		),
	};
}

function resizeBox(box: FloatBox, dx: number, dy: number) {
	return {
		...box,
		width: Math.min(innerWidth - box.left, Math.max(340, box.width + dx)),
		height: Math.min(innerHeight - box.top, Math.max(350, box.height + dy)),
	};
}
function usePosition() {
	const { state } = useStudio().prefs;
	const size = useStore(state, (s) => s.size);
	const saved = useStore(state, (s) => s.floatBox);
	const [box, set] = useState(() => constrain(saved, size));
	useLayoutEffect(() => {
		const fit = () => set(constrain(saved, size));
		fit();
		window.addEventListener("resize", fit);
		return () => window.removeEventListener("resize", fit);
	}, [saved, size]);
	function start(e: PointerEvent<HTMLElement>) {
		if (e.button || !e.isPrimary || !(e.target instanceof Element)) return;
		const resize = e.target.matches(".float-grip");
		if (
			!resize &&
			(!e.target.closest(".session-tools") ||
				e.target.closest("button,input,textarea,select"))
		)
			return;
		e.preventDefault();
		const el = e.currentTarget;
		el.setPointerCapture(e.pointerId);
		el.dataset.drag = resize ? "resize" : "move";
		let next = box;
		el.onpointermove = (event) => {
			const dx = event.clientX - e.clientX,
				dy = event.clientY - e.clientY;
			next = resize
				? resizeBox(box, dx, dy)
				: constrain({ ...box, left: box.left + dx, top: box.top + dy }, size);
			set(next);
		};
		el.onlostpointercapture = () => {
			el.onpointermove = el.onlostpointercapture = null;
			delete el.dataset.drag;
			state.setState({ floatBox: next });
		};
	}
	return { style: box, onPointerDown: start };
}

export function AgentFloat() {
	const { ws } = useStudio();
	const ref = useRef<HTMLElement>(null);
	const position = usePosition();
	useLayoutEffect(() => {
		const origin = document.activeElement;
		ref.current?.querySelector("textarea")?.focus();
		return () => {
			if (origin instanceof HTMLElement) origin.focus({ preventScroll: true });
		};
	}, []);
	return (
		<aside
			ref={ref}
			className="agent-float"
			aria-label="Agent 浮窗"
			{...position}
		>
			<button
				type="button"
				className="dismiss"
				aria-label="关闭浮窗"
				onClick={() => ws.agent.show(false)}
			>
				×
			</button>
			<AgentPanel agent={ws.agent} />
			<span className="float-grip" aria-hidden="true" />
		</aside>
	);
}
