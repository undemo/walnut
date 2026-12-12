import type { Range, Transaction } from "@codemirror/state";
import { Decoration, type EditorView } from "@codemirror/view";
import type { AlignmentEntry, Result } from "@leaf/protocol";
import type { DocumentSession } from "./document.ts";
import { markLayer } from "./patch-marks.ts";

export const stripes = markLayer(),
	flashes = markLayer();
const labels = {
	synced: "已同步",
	pending: "待同步",
	"zh-stale": "中文过期",
	conflict: "冲突",
	pinned: "已锁定",
};
export function label(row: AlignmentEntry, available: boolean) {
	if (
		row.status === "zh-stale" &&
		available &&
		(row.activity === "idle" || row.activity === "review")
	)
		return labels.pending;
	return labels[row.status];
}
type Side = "zh" | "en";
type Status = Result<"bilingual.status">;

export function flash(view: EditorView, tr: Transaction) {
	if (!view.dom.isConnected) return;
	const spans: Range<Decoration>[] = [];
	const mark = Decoration.mark({ class: "translated-word" });
	tr.changes.iterChangedRanges((a, b, start, end) => {
		if (end <= start) return;
		const change = tr.newDoc.sliceString(start, end);
		const text = change.trim();
		if (!text) return;
		let from = start + change.indexOf(text),
			to = from + text.length;
		if (a !== b && /^[\p{Script=Latin}\d]+$/u.test(text)) {
			from = view.state.wordAt(from)?.from ?? from;
			to = view.state.wordAt(to)?.to ?? to;
		}
		spans.push(mark.range(from, to));
	});
	const set = Decoration.set(spans, true);
	view.dispatch({ effects: flashes.set(set) });
	if (spans.length)
		setTimeout(() => {
			if (view.state.field(flashes.field) === set)
				view.dispatch({ effects: flashes.set(Decoration.none) });
		}, 2450);
}

function compatible(doc: DocumentSession, data: Status, side: Side) {
	return (
		doc.synced &&
		doc.version === (side === "en" ? data.enVersion : data.shadow?.version)
	);
}
export function paint(doc: DocumentSession, side: Side, data?: Status) {
	if (data && !compatible(doc, data, side)) return;
	const lines = new Map<number, Decoration>();
	for (const row of data?.entries ?? []) {
		const part = row[side];
		if (!part) continue;
		const title = label(row, !!data?.available);
		const style = Decoration.line({
			class: `pair-line pair-${row.status}`,
			attributes: { title, "data-block": part.id },
		});
		const { doc: text } = doc.view.state;
		const last = text.lineAt(part.range.to).number;
		for (let i = text.lineAt(part.range.from).number; i <= last; i++)
			lines.set(text.line(i).from, style);
	}
	const ranges = [...lines].map(([pos, d]) => d.range(pos));
	doc.view.dispatch({ effects: stripes.set(Decoration.set(ranges, true)) });
}

function bounds(view: EditorView, entry: AlignmentEntry, side: Side) {
	const part = entry[side];
	if (!part) return;
	const { from, to } = part.range;
	const top = view.lineBlockAt(from).top;
	return { top, bottom: view.lineBlockAt(to).bottom };
}

function offset(from: EditorView, to: EditorView, side: Side, data: Status) {
	const y = from.scrollDOM.scrollTop - from.documentPadding.top;
	let distance = Infinity,
		target = 0;
	for (const entry of data.entries) {
		const a = bounds(from, entry, side),
			b = bounds(to, entry, side === "zh" ? "en" : "zh");
		if (!a || !b) continue;
		const gap = Math.max(0, a.top - y, y - a.bottom);
		if (gap >= distance) continue;
		distance = gap;
		const fraction = Math.min(
			1,
			Math.max(0, (y - a.top) / Math.max(1, a.bottom - a.top)),
		);
		target = b.top + (b.bottom - b.top) * fraction;
	}
	return target + to.documentPadding.top;
}

function mirror(
	a: DocumentSession,
	b: DocumentSession,
	side: Side,
	data?: Status,
) {
	if (
		!data ||
		!compatible(a, data, side) ||
		!compatible(b, data, side === "zh" ? "en" : "zh")
	)
		return;
	const y = offset(a.view, b.view, side, data);
	if (Math.abs(b.view.scrollDOM.scrollTop - y) > 1)
		b.view.scrollDOM.scrollTop = y;
}
function intent(
	view: EditorView,
	signal: AbortSignal,
	drive: () => void,
	select: () => void,
) {
	const root = view.dom;
	for (const event of [
		"wheel",
		"pointerdown",
		"keydown",
		"touchstart",
		"focusin",
	])
		root.addEventListener(event, drive, { signal, passive: true });
	for (const event of ["keyup", "pointerup", "focusin", "input"])
		root.addEventListener(event, () => queueMicrotask(select), { signal });
}
/** Only the pane with the latest user input drives scrolling. Never feed a mirrored scroll back. */
export function linkScroll(
	zh: DocumentSession,
	en: DocumentSession,
	get: () => Status | undefined,
	select: (side: Side) => void,
) {
	const controller = new AbortController();
	const { signal } = controller;
	let driver: Side = "en",
		frame = 0;
	const drive = (side: Side) => {
		driver = side;
	};
	for (const side of ["zh", "en"] as const) {
		const a = side === "zh" ? zh : en,
			b = side === "zh" ? en : zh;
		intent(
			a.view,
			signal,
			() => drive(side),
			() => select(side),
		);
		a.view.scrollDOM.addEventListener(
			"scroll",
			() => {
				if (driver !== side || frame) return;
				frame = requestAnimationFrame(() => {
					frame = 0;
					if (driver === side) mirror(a, b, side, get());
				});
			},
			{ signal },
		);
	}
	return () => {
		controller.abort();
		cancelAnimationFrame(frame);
	};
}
