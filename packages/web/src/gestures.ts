import type { Rect } from "@leaf/protocol";
import { type DisplayPage, mark } from "./sheet.ts";
import type { WorkspaceView } from "./store.ts";

function display(
	ws: WorkspaceView,
	target: EventTarget | null,
): DisplayPage | undefined {
	if (!(target instanceof HTMLImageElement)) return;
	const page = Number(target.dataset.page),
		hash = target.dataset.hash;
	const f = ws.store.getState().frame,
		p = f?.pages.find((v) => v.index === page);
	if (!f || !p || p.hash !== hash) {
		ws.locations.state.setState({ message: "预览更新中，请在新页面上重试" });
		return;
	}
	return {
		image: target,
		page,
		hash,
		width: p.width,
		height: p.height,
		view: { revision: f.revision, seq: f.seq },
	};
}
function point(e: MouseEvent, p: DisplayPage) {
	const b = p.image.getBoundingClientRect();
	return {
		x: Math.max(
			0,
			Math.min(p.width, ((e.clientX - b.left) * p.width) / b.width),
		),
		y: Math.max(
			0,
			Math.min(p.height, ((e.clientY - b.top) * p.height) / b.height),
		),
	};
}
type Point = ReturnType<typeof point>;
function bounds(a: Point, b: Point): Rect {
	return {
		x: Math.min(a.x, b.x),
		y: Math.min(a.y, b.y),
		width: Math.abs(a.x - b.x),
		height: Math.abs(a.y - b.y),
	};
}
class Drag {
	private overlay?: HTMLElement;
	constructor(
		readonly page: DisplayPage,
		readonly start: Point,
		readonly pointer: number,
	) {}
	move(event: PointerEvent) {
		this.clear();
		const { page: p } = this;
		this.overlay = mark(
			p.image,
			bounds(this.start, point(event, p)),
			p.width,
			p.height,
			"pdf-box",
		);
	}
	clear() {
		this.overlay?.remove();
	}
}
class Gesture {
	private drag: Drag | undefined;
	private tap: { page: DisplayPage; xy: Point } | undefined;
	constructor(
		private panel: HTMLElement,
		private ws: WorkspaceView,
	) {}
	down = (e: PointerEvent) => {
		if (
			e.button !== 0 ||
			!e.isPrimary ||
			(!e.altKey && !this.ws.locations.state.getState().box)
		)
			return;
		e.preventDefault();
		this.ws.locations.cancel();
		const page = display(this.ws, e.target);
		if (!page) return;
		const xy = point(e, page);
		if (e.altKey) this.tap = { page, xy };
		else this.drag = new Drag(page, xy, e.pointerId);
		this.panel.setPointerCapture(e.pointerId);
	};
	move = (e: PointerEvent) => {
		if (this.drag?.pointer === e.pointerId) this.drag.move(e);
	};
	up = (e: PointerEvent) => {
		if (this.tap) {
			const { page, xy } = this.tap;
			this.clear();
			this.ws.locations.backward(page, xy.x, xy.y);
		} else if (this.drag?.pointer === e.pointerId) {
			const { page, start } = this.drag;
			const rect = bounds(start, point(e, page));
			this.clear();
			if (!page.image.isConnected)
				this.ws.locations.state.setState({
					message: "预览更新中，请在新页面上重试",
				});
			else if (rect.width && rect.height) this.ws.locations.box(page, rect);
		}
	};
	clear = () => {
		this.drag?.clear();
		this.tap = undefined;
		this.drag = undefined;
	};
}
export function gestures(panel: HTMLElement, ws: WorkspaceView) {
	const abort = new AbortController(),
		options = { signal: abort.signal };
	const g = new Gesture(panel, ws);
	panel.addEventListener(
		"click",
		(e) => {
			if (e.altKey || ws.locations.state.getState().box) return;
			const page = display(ws, e.target);
			if (!page) return;
			const { x, y } = point(e, page);
			ws.locations.backward(page, x, y);
		},
		options,
	);
	panel.addEventListener("pointerdown", g.down, options);
	panel.addEventListener("pointermove", g.move, options);
	panel.addEventListener("pointerup", g.up, options);
	panel.addEventListener("lostpointercapture", g.clear, options);
	return () => {
		abort.abort();
		g.clear();
	};
}
