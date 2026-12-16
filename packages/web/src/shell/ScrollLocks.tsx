import { type RefObject, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { paragraphOffset } from "../bilingual-editor.ts";
import type { WorkspaceView } from "../store.ts";
import { mac } from "./keys.ts";
import {
	type Alignment,
	isLocked,
	type Paragraphs,
	scrollSync,
} from "./scrollSync.ts";
import { useStudio } from "./workspace.ts";

type Pair = {
	id: string;
	paragraphs?: Paragraphs;
	left: HTMLElement;
	right: HTMLElement;
	x: number;
	top: number;
	bottom: number;
};
const selector =
	".cm-scroller,.pdf .pages,.file-preview,.history-diff,.timeline";
function neighbors(root: HTMLElement) {
	const panels = Array.from(
		root.querySelectorAll<HTMLElement>(selector),
		(node) => ({ node, box: node.getBoundingClientRect() }),
	).filter(
		({ box, node }) => box.width && box.height && node.checkVisibility(),
	);
	const pairs: Pair[] = [];
	const origin = root.getBoundingClientRect();
	for (const a of panels)
		for (const b of panels) {
			const gap = b.box.left - a.box.right;
			const top = Math.max(a.box.top, b.box.top),
				bottom = Math.min(a.box.bottom, b.box.bottom);
			if (gap < 0 || gap > 40 || bottom - top < 48) continue;
			const x = (b.box.left + a.box.right) / 2 - origin.left;
			pairs.push({
				left: a.node,
				right: b.node,
				x,
				top: top - origin.top,
				bottom: bottom - origin.top,
				id:
					[a.node, b.node]
						.map(
							(n) =>
								n.closest("[data-path]")?.getAttribute("data-path") ??
								n.className,
						)
						.join("|") +
					":" +
					pairs.length,
			});
		}
	return pairs;
}
function connect(
	root: HTMLElement,
	pairs: Pair[],
	toggles: Set<string>,
	anchors: Map<string, Alignment>,
	ws: WorkspaceView,
	lastInput: RefObject<HTMLElement | null>,
) {
	const sync = scrollSync(pairs, toggles, anchors);
	const controller = new AbortController();
	const { signal } = controller;
	const options = { signal, capture: true, passive: true };
	let inverted = false;
	const key = (e: KeyboardEvent | WheelEvent | PointerEvent | TouchEvent) => {
		inverted = mac ? e.metaKey : e.altKey;
	};
	window.addEventListener("keydown", key, options);
	window.addEventListener("keyup", key, options);
	window.addEventListener(
		"blur",
		() => {
			inverted = false;
		},
		options,
	);
	root.addEventListener("wheel", key, options);
	root.addEventListener("pointerdown", key, options);
	root.addEventListener("touchstart", key, options);
	const resize = new ResizeObserver(sync.refresh);
	const panels = new Set(pairs.flatMap(({ left, right }) => [left, right]));
	for (const panel of panels) {
		const content = panel.querySelector(".cm-content");
		if (content) resize.observe(content);
		resize.observe(panel);
		panel.addEventListener(
			"scroll",
			() => {
				const reverse = inverted;
				requestAnimationFrame(() => {
					if (!signal.aborted) sync.scroll(panel, reverse);
				});
			},
			{ signal },
		);
	}
	const pair = pairs.find((p) => p.paragraphs);
	if (pair) {
		const original = ws.store.getState().active;
		const { shadow } = ws.bilingual.state.getState();
		for (const doc of [original, shadow]) {
			if (!doc) continue;
			const { view } = doc;
			const drive = () => {
				lastInput.current = view.scrollDOM;
				sync.intent(view.scrollDOM, inverted);
			};
			if (lastInput.current === view.scrollDOM && isLocked(pair, toggles))
				drive();
			for (const name of ["wheel", "pointerdown", "touchstart", "focusin"])
				view.dom.addEventListener(name, drive, options);
			view.dom.addEventListener(
				"keydown",
				(e) => {
					if (e.key !== "Meta" && e.key !== "Alt") drive();
				},
				options,
			);
			view.contentDOM.addEventListener(
				"pointerup",
				(e) => {
					if (e.button !== 0 || !view.state.selection.main.empty) return;
					sync.intent(view.scrollDOM, inverted, e.clientY);
				},
				options,
			);
		}
		const off = ws.bilingual.state.subscribe((s, old) => {
			if (s.data !== old.data)
				requestAnimationFrame(() => {
					if (!signal.aborted) sync.refresh();
				});
		});
		signal.addEventListener("abort", off);
	} else lastInput.current = null;
	return () => {
		resize.disconnect();
		controller.abort();
	};
}

export function ScrollLocks() {
	const studio = useStudio();
	const layer = useRef<HTMLDivElement>(null);
	const lastInput = useRef<HTMLElement | null>(null);
	const [adjacent, setPairs] = useState<Pair[]>([]);
	const [toggles, setToggles] = useState(new Set<string>());
	const { ws } = studio;
	const original = useStore(ws.store, (s) => s.active);
	const shadow = useStore(ws.bilingual.state, (s) => s.shadow);
	const pairs = useMemo(() => {
		if (!original || !shadow) return adjacent;
		const en = original.view.scrollDOM,
			zh = shadow.view.scrollDOM;
		return adjacent.map((pair) => {
			const sides = [pair.left, pair.right];
			if (!sides.includes(en) || !sides.includes(zh)) return pair;
			const paragraphs: Paragraphs = {
				original: en,
				offset: (source, click) =>
					paragraphOffset(
						original,
						shadow,
						ws.bilingual.state.getState().data,
						source === en ? "en" : "zh",
						click,
					),
			};
			return { ...pair, id: `bilingual:${original.path}`, paragraphs };
		});
	}, [adjacent, original, shadow, ws]);
	const anchors = useRef(new Map<string, Alignment>());
	const [near, setNear] = useState<string>();
	useEffect(() => {
		const root = layer.current?.parentElement;
		if (!root) return;
		let frame = 0;
		const measure = () => {
			cancelAnimationFrame(frame);
			frame = requestAnimationFrame(() => {
				const next = neighbors(root);
				setPairs((old) =>
					old.length === next.length &&
					old.every(
						(p, i) =>
							p.left === next[i]?.left &&
							p.right === next[i]?.right &&
							p.x === next[i]?.x &&
							p.top === next[i]?.top &&
							p.bottom === next[i]?.bottom &&
							p.id === next[i]?.id,
					)
						? old
						: next,
				);
			});
		};
		const observer = new MutationObserver(measure);
		observer.observe(root, { subtree: true, childList: true });
		const resize = new ResizeObserver(measure);
		resize.observe(root);
		const layout = studio.api.onDidLayoutChange(measure);
		measure();
		return () => {
			layout.dispose();
			observer.disconnect();
			resize.disconnect();
			cancelAnimationFrame(frame);
		};
	}, [studio]);
	useEffect(() => {
		const root = layer.current?.parentElement;
		if (root)
			return connect(root, pairs, toggles, anchors.current, ws, lastInput);
	}, [pairs, toggles, ws]);
	useEffect(() => {
		const root = layer.current?.parentElement;
		if (!root) return;
		const origin = root.getBoundingClientRect();
		const move = (e: PointerEvent) => {
			const x = e.clientX - origin.left,
				y = e.clientY - origin.top;
			setNear(
				pairs.find(
					(p) => Math.abs(p.x - x) <= 16 && p.top <= y && y <= p.bottom,
				)?.id,
			);
		};
		const leave = () => setNear(undefined);
		root.addEventListener("pointermove", move);
		root.addEventListener("pointerleave", leave);
		return () => {
			root.removeEventListener("pointermove", move);
			root.removeEventListener("pointerleave", leave);
		};
	}, [pairs]);
	return (
		<div ref={layer} className="scroll-locks">
			{pairs.map((pair) => {
				const { id, x, bottom } = pair;
				const locked = isLocked(pair, toggles);
				return (
					<button
						type="button"
						key={id}
						aria-label="同步滚动"
						title={`同步滚动 · 按住 ${mac ? "Command" : "Alt"} 反转`}
						aria-pressed={locked}
						data-near={near === id || undefined}
						style={{ left: x, top: bottom }}
						onClick={() => {
							anchors.current.delete(id);
							const next = new Set(toggles);
							if (!next.delete(id)) next.add(id);
							setToggles(next);
						}}
					>
						<svg
							width="13"
							height="13"
							viewBox="0 0 16 16"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.4"
							strokeLinecap="round"
							strokeLinejoin="round"
							aria-hidden="true"
						>
							<rect x="3" y="7" width="10" height="7" rx="1.5" />
							<path
								d={locked ? "M5 7V5a3 3 0 0 1 6 0v2" : "M5 7V5a3 3 0 0 1 6 0"}
							/>
						</svg>
					</button>
				);
			})}
		</div>
	);
}
