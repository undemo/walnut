import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import type { PatchView } from "@leaf/protocol";
import type { DocumentSession } from "./document.ts";

export function markLayer() {
	const marks = StateEffect.define<DecorationSet>();
	const field = StateField.define<DecorationSet>({
		create: () => Decoration.none,
		update(value, t) {
			for (const effect of t.effects) if (effect.is(marks)) return effect.value;
			return value.map(t.changes);
		},
		provide: (f) => EditorView.decorations.from(f),
	});

	return { field, set: marks.of.bind(marks) };
}
const mark = Decoration.mark({ class: "agent-mark" });
export const patchMarks = markLayer();
/** Local typing maps existing marks. Only server positions from a matching version can add new ones. */
export function highlight(doc: DocumentSession, items: PatchView[]) {
	const ranges = items.flatMap((item) => {
		const { patch } = item;
		const shadow = doc.path === `.leaf/zh/${patch.anchor.path}`;
		const location = shadow ? item.zhLocation : item.location;
		if (
			!doc.synced ||
			(!shadow && patch.anchor.path !== doc.path) ||
			patch.status !== "proposed" ||
			location?.version !== doc.version
		)
			return [];
		const { from, to } = location.range;
		return [mark.range(from, to)];
	});
	if (ranges.length || doc.view.state.field(patchMarks.field).size)
		doc.view.dispatch({
			effects: patchMarks.set(Decoration.set(ranges, true)),
		});
}
