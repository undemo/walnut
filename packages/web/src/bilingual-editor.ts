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
	"zh-stale": "译稿待更新",
	conflict: "同步冲突，需选择处理方式",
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

type Anchor = [number, number];

/** Strictly monotone anchors give both scroll directions the same piecewise map. */
export function interpolate(points: Anchor[], y: number) {
	let [x0, y0] = [0, 0];
	for (const [x1, y1] of points) {
		if (y <= x1) return y0 + ((y1 - y0) * (y - x0)) / (x1 - x0);
		x0 = x1;
		y0 = y1;
	}
	return y0;
}
function limit(view: EditorView) {
	return view.scrollDOM.scrollHeight - view.scrollDOM.clientHeight;
}
function offset(
	from: EditorView,
	to: EditorView,
	side: Side,
	data: Status,
	click?: number,
) {
	const max = limit(from),
		end = limit(to);
	if (!end || (!max && click === undefined)) return;
	const y = from.scrollDOM.scrollTop;
	if (click === undefined) {
		if (y < 1) return 0;
		if (y >= max - 1) return end;
	}
	const points: Anchor[] = [];
	const source = from.documentPadding.top - from.scrollDOM.clientHeight / 2;
	const target = to.documentPadding.top - to.scrollDOM.clientHeight / 2;
	let left = 0,
		right = 0;
	for (const entry of data.entries) {
		const a = bounds(from, entry, side),
			b = bounds(to, entry, side === "zh" ? "en" : "zh");
		if (!a || !b) continue;
		if (click !== undefined) {
			const pos = click - from.documentTop;
			if (pos >= a.top && pos <= a.bottom) {
				const fraction = (pos - a.top) / Math.max(1, a.bottom - a.top);
				return (
					to.scrollDOM.scrollTop +
					to.documentTop +
					b.top +
					fraction * (b.bottom - b.top) -
					click
				);
			}
			continue;
		}
		for (const edge of ["top", "bottom"] as const) {
			const x1 = a[edge] + source,
				y1 = b[edge] + target;
			if (x1 <= left || x1 >= max || y1 <= right || y1 >= end) continue;
			points.push([x1, y1]);
			left = x1;
			right = y1;
		}
	}
	if (click !== undefined) return;
	points.push([max, end]);
	return interpolate(points, y);
}
export function paragraphOffset(
	original: DocumentSession,
	shadow: DocumentSession,
	data: Status | undefined,
	side: Side,
	click?: number,
) {
	if (
		!data ||
		data.path !== original.path ||
		data.shadow?.path !== shadow.path ||
		!compatible(original, data, "en") ||
		!compatible(shadow, data, "zh")
	)
		return;
	const [from, to] = side === "en" ? [original, shadow] : [shadow, original];
	return offset(from.view, to.view, side, data, click);
}
