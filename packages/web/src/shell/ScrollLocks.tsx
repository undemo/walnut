import { useEffect, useRef, useState } from "react";
import { useStudio } from "./workspace.ts";

type Pair = {
	id: string;
	left: HTMLElement;
	right: HTMLElement;
	x: number;
	y: number;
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
			const y = (bottom + top) / 2 - origin.top;
			pairs.push({
				left: a.node,
				right: b.node,
				x,
				y,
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
function connect(root: HTMLElement, pairs: Pair[], locks: Set<string>) {
	const last = new Map<HTMLElement, number>();
	for (const { left, right } of pairs)
		for (const node of [left, right]) last.set(node, node.scrollTop);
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
	root.addEventListener(
		"scroll",
		(e) => {
			const source = e.target;
			if (!(source instanceof HTMLElement)) return;
			const before = last.get(source);
			if (before === undefined || source.scrollTop === before) return;
			const delta = source.scrollTop - before;
			last.set(source, source.scrollTop);
			const seen = new Set([source]);
			for (const node of seen)
				for (const { left, right, id } of pairs) {
					if ((node !== left && node !== right) || locks.has(id) === alt)
						continue;
					const peer = node === left ? right : left;
					if (seen.has(peer)) continue;
					seen.add(peer);
					peer.scrollTop += delta;
					last.set(peer, peer.scrollTop);
				}
		},
		options,
	);
	return () => controller.abort();
}

export function ScrollLocks() {
	const studio = useStudio();
	const layer = useRef<HTMLDivElement>(null);
	const [pairs, setPairs] = useState<Pair[]>([]);
	const [locks, setLocks] = useState(new Set<string>());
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
							p.y === next[i]?.y,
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
		if (root) return connect(root, pairs, locks);
	}, [pairs, locks]);
	return (
		<div ref={layer} className="scroll-locks">
			{pairs.map(({ id, x, y }) => (
				<button
					type="button"
					key={id}
					aria-label="同步滚动"
					title="同步滚动 · 按住 Alt / Option 反转"
					aria-pressed={locks.has(id)}
					style={{ left: x, top: y }}
					onClick={() =>
						setLocks((old) => {
							const next = new Set(old);
							if (!next.delete(id)) next.add(id);
							return next;
						})
					}
				>
					<svg
						width="32"
						height="16"
						viewBox="0 0 32 16"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.4"
						strokeLinecap="round"
						strokeLinejoin="round"
						aria-hidden="true"
					>
						<path d="M8 8H2l3-3M2 8l3 3M24 8h6l-3-3M30 8l-3 3" />
						<rect x="11" y="7" width="10" height="7" rx="1.5" />
						<path
							d={
								locks.has(id)
									? "M13 7V5a3 3 0 0 1 6 0v2"
									: "M13 7V5a3 3 0 0 1 6 0"
							}
						/>
					</svg>
				</button>
			))}
		</div>
	);
}
