import { useEffect, useRef, useState } from "react";
import { type Alignment, scrollSync } from "./scrollSync.ts";
import { useStudio } from "./workspace.ts";

type Pair = {
	id: string;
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
	locks: Set<string>,
	anchors: Map<string, Alignment>,
) {
	const sync = scrollSync(pairs, locks, anchors);
	let alt = false;
	const controller = new AbortController();
	const options = { signal: controller.signal, capture: true };
	const key = (e: KeyboardEvent | WheelEvent | PointerEvent) => {
		alt = e.altKey;
	};
	window.addEventListener("keydown", key, options);
	window.addEventListener("keyup", key, options);
	window.addEventListener(
		"blur",
		() => {
			alt = false;
		},
		options,
	);
	root.addEventListener("wheel", key, options);
	root.addEventListener("pointerdown", key, options);
	// Wrapped lines are measured by CodeMirror as they enter the viewport.
	const resize = new ResizeObserver(sync.refresh);
	const panels = new Set(pairs.flatMap(({ left, right }) => [left, right]));
	for (const panel of panels) {
		const content = panel.querySelector(".cm-content");
		if (content) resize.observe(content);
		panel.addEventListener(
			"scroll",
			() => {
				const inverted = alt;
				requestAnimationFrame(() => {
					if (!controller.signal.aborted) sync.scroll(panel, inverted);
				});
			},
			{ signal: controller.signal },
		);
	}
	return () => {
		resize.disconnect();
		controller.abort();
	};
}

export function ScrollLocks() {
	const studio = useStudio();
	const layer = useRef<HTMLDivElement>(null);
	const [pairs, setPairs] = useState<Pair[]>([]);
	const [locks, setLocks] = useState(new Set<string>());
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
		if (root) return connect(root, pairs, locks, anchors.current);
	}, [pairs, locks]);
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
			{pairs.map(({ id, x, bottom }) => (
				<button
					type="button"
					key={id}
					aria-label="同步滚动"
					title="同步滚动 · 按住 Alt / Option 反转"
					aria-pressed={locks.has(id)}
					data-near={near === id || undefined}
					style={{ left: x, top: bottom }}
					onClick={() => {
						anchors.current.delete(id);
						const next = new Set(locks);
						if (!next.delete(id)) next.add(id);
						setLocks(next);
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
							d={
								locks.has(id)
									? "M5 7V5a3 3 0 0 1 6 0v2"
									: "M5 7V5a3 3 0 0 1 6 0"
							}
						/>
					</svg>
				</button>
			))}
		</div>
	);
}
