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
