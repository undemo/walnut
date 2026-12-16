import { type RefObject, useEffect, useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";
import { mac } from "../shell/keys.ts";
import { type Studio, useStudio } from "../shell/workspace.ts";

type Panel = RefObject<HTMLDivElement | null>;
type Direction = "zoomIn" | "zoomOut" | "resetZoom";
function resize(
	studio: Studio,
	box: HTMLElement,
	value: number | null,
	point?: WheelEvent,
) {
	const current = studio.state.getState();
	const fit = value === null;
	const zoom = fit
		? current.zoom
		: Math.round(Math.min(500, Math.max(10, value)));
	if (zoom === current.zoom && fit === current.fit) return;
	const bounds = box.getBoundingClientRect();
	const x = point?.clientX ?? bounds.left + bounds.width / 2;
	const y = point?.clientY ?? bounds.top + bounds.height / 2;
	const sheet =
		Array.from(box.querySelectorAll<HTMLElement>(".sheet")).find(
			(el) => el.getBoundingClientRect().bottom >= y,
		) ?? box.querySelector<HTMLElement>(".sheet:last-of-type");
	if (!sheet) return;
	const before = sheet.getBoundingClientRect();
	box.toggleAttribute("data-fit", fit);
	box.style.setProperty("--zoom", String(zoom / 100));
	const after = sheet.getBoundingClientRect();
	const ratio = after.width / before.width;
	box.scrollBy({
		left: after.left - before.left + (x - before.left) * (ratio - 1),
		top: after.top - before.top + (y - before.top) * (ratio - 1),
		behavior: "instant",
	});
	studio.state.setState({ zoom, fit });
}
export function zoom(studio: Studio, cmd: Direction) {
	const box = document.querySelector<HTMLElement>(".pdf .pages");
	if (!box) return;
	const current = studio.state.getState().zoom;
	const next =
		cmd === "zoomIn"
			? Math.floor(current / 10) + 1
			: Math.ceil(current / 10) - 1;
	resize(studio, box, cmd === "resetZoom" ? null : next * 10);
	box.focus({ preventScroll: true });
}
function center(box: HTMLElement, seam: HTMLElement) {
	const b = seam.getBoundingClientRect();
	box.scrollTop +=
		b.top +
		b.height / 2 -
		box.getBoundingClientRect().top -
		box.clientHeight / 2;
}
export function toggleSeam(studio: Studio, index?: number) {
	const { seam, page } = studio.state.getState();
	const count = studio.ws.store.getState().frame?.pages.length ?? 0;
	if (count < 2 && !seam) return;
	const next =
		seam && (!index || index === seam)
			? 0
			: (index ?? Math.min(page, count - 1));
	studio.ws.locations.stopFollowing();
	studio.state.setState({ seam: next });
	document.querySelector<HTMLElement>(".pages")?.focus({ preventScroll: true });
}
function useSeam(panel: Panel) {
	const { state, ws } = useStudio();
	const seam = useStore(state, (s) => s.seam);
	const frame = useStore(ws.store, (s) => s.frame);
	useLayoutEffect(() => {
		const box = panel.current;
		if (!box || !seam) return;
		const node = box.querySelector<HTMLElement>(`[data-seam="${seam}"]`);
		if (!node) {
			if (frame?.stage === "converged") state.setState({ seam: 0 });
			return;
		}
		const align = () => center(box, node);
		const observer = new ResizeObserver(align);
		observer.observe(box);
		for (const page of box.querySelectorAll(".sheet")) observer.observe(page);
		align();
		return () => observer.disconnect();
	}, [state, seam, panel, frame]);
	return seam;
}
function useFollow() {
	const { ws, state, prefs } = useStudio();
	const enabled = useStore(prefs.state, (s) => s.follow);
	const suspended = useStore(state, (s) => !!(s.paused || s.seam || s.trial));
	const doc = useStore(ws.store, (s) => s.active);
	const id = useStore(
		ws.store,
		(s) =>
			s.blocks.find((b) => b.range.from <= s.cursor && b.range.to >= s.cursor)
				?.id,
	);
	const last = useRef(id);
	useEffect(() => {
		const previous = last.current;
		last.current = id;
		if (!enabled || suspended || !id || previous === id || !doc?.view.hasFocus)
			return;
		const timer = setTimeout(() => {
			const { blocks } = ws.store.getState();
			const block = blocks.find((b) => b.id === id);
			if (!block || !doc.view.hasFocus || !doc.view.state.selection.main.empty)
				return;
			const top = doc.view.coordsAtPos(block.range.from)?.top;
			if (top !== undefined) ws.locations.forward(top);
		}, 350);
		return () => {
			clearTimeout(timer);
			ws.locations.stopFollowing();
		};
	}, [ws, id, doc, enabled, suspended]);
	return enabled;
}
function wheelZoom(
	studio: Studio,
	box: HTMLElement,
	seam: number,
	pause: () => void,
	options: { signal: AbortSignal },
) {
	const { state } = studio;
	box.addEventListener(
		"wheel",
		(e) => {
			if (!e.ctrlKey && (mac || !e.metaKey)) {
				if (seam) e.preventDefault();
				else pause();
				return;
			}
			e.preventDefault();
			const factor = Math.exp(-e.deltaY * (e.deltaMode ? 0.04 : 0.003));
			resize(studio, box, state.getState().zoom * factor, e);
		},
		{ ...options, passive: false },
	);
}
export function useNavigation(panel: Panel) {
	const studio = useStudio();
	const { state, ws } = studio;
	const seam = useSeam(panel);
	const enabled = useFollow();
	useEffect(() => {
		const box = panel.current;
		if (!box) return;
		const abort = new AbortController();
		const options = { signal: abort.signal };
		const pause = () => {
			ws.locations.stopFollowing();
			if (enabled && !seam) state.setState({ paused: true });
		};
		wheelZoom(studio, box, seam, pause, options);
		box.addEventListener("touchmove", pause, options);
		box.addEventListener(
			"pointerdown",
			(e) => {
				if (
					e.target === box ||
					e.target instanceof HTMLImageElement ||
					e.altKey ||
					ws.locations.state.getState().box
				)
					pause();
			},
			options,
		);
		box.addEventListener(
			"keydown",
			(e) => {
				if (/^(Arrow|Page|Home|End| )/.test(e.key)) {
					if (seam) e.preventDefault();
					else pause();
				}
			},
			options,
		);
		return () => abort.abort();
	}, [panel, enabled, state, studio, seam, ws]);
	return { enabled, seam };
}
