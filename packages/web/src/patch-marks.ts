import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView } from "@codemirror/view";
import type { PatchView } from "@leaf/protocol";
import type { DocumentSession } from "./document.ts";

const marks = StateEffect.define<DecorationSet>();
const mark = Decoration.mark({ class: "agent-mark" });
export const patchMarks = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(value, t) {
		for (const effect of t.effects) if (effect.is(marks)) return effect.value;
		return value.map(t.changes);
	},
	provide: (f) => EditorView.decorations.from(f),
});

/** Local typing maps existing marks. Only server positions from a matching version can add new ones. */
export function highlight(doc: DocumentSession, items: PatchView[]) {
	const ranges = items.flatMap(({ patch, location }) => {
		if (
			!doc.synced ||
			patch.anchor.path !== doc.path ||
			patch.status !== "proposed" ||
			location?.version !== doc.version
		)
			return [];
		const { from, to } = location.range;
		return [mark.range(from, to)];
	});
	if (ranges.length || doc.view.state.field(patchMarks).size)
		doc.view.dispatch({ effects: marks.of(Decoration.set(ranges, true)) });
}
