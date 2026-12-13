import {
	EditorState,
	StateEffect,
	StateField,
	Transaction,
} from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { type ReactNode, useLayoutEffect, useMemo } from "react";
import { createPortal } from "react-dom";
import type { DocumentSession } from "../document.ts";

class Content extends WidgetType {
	constructor(readonly host: HTMLElement) {
		super();
	}
	toDOM() {
		return this.host;
	}
}
type Span = { from: number; to: number };
type Placement = {
	deco: Decoration | null;
	range: (Span & { lock: boolean }) | null;
};
const place = StateEffect.define<Placement>();
const field = StateField.define<Placement>({
	create: () => ({ deco: null, range: null }),
	update(value, tr) {
		for (const e of tr.effects) if (e.is(place)) return e.value;
		if (!value.range || !tr.docChanged) return value;
		const { from, to, lock } = value.range;
		if (!lock || tr.changes.touchesRange(from, to))
			return { deco: null, range: null };
		return {
			...value,
			range: { from: tr.changes.mapPos(from), to: tr.changes.mapPos(to), lock },
		};
	},
	provide: (f) =>
		EditorView.decorations.from(f, ({ deco, range }) =>
			deco && range
				? Decoration.set(deco.range(range.from, range.to))
				: Decoration.none,
		),
});
export const inline = [
	field,
	EditorState.changeFilter.of((tr) => {
		const span = tr.startState.field(field).range;
		if (!span?.lock || tr.annotation(Transaction.remote)) return true;
		const text = tr.startState.doc;
		return !tr.changes.touchesRange(
			text.lineAt(span.from).from,
			text.lineAt(span.to).to,
		);
	}),
];
export function Inline({
	doc,
	from,
	to = from,
	children,
}: {
	doc: DocumentSession;
	from: number;
	to?: number;
	children: ReactNode;
}) {
	const host = useMemo(() => document.createElement("div"), []);
	useLayoutEffect(() => {
		const lock = from !== to;
		const options = { widget: new Content(host), block: true };
		const deco = lock
			? Decoration.replace(options)
			: Decoration.widget({ ...options, side: 1 });
		const { view } = doc;
		view.dispatch({ effects: place.of({ range: { from, to, lock }, deco }) });
		view.requestMeasure();
		const id = requestAnimationFrame(() =>
			host.scrollIntoView({ block: "nearest" }),
		);
		return () => {
			cancelAnimationFrame(id);
			view.dispatch({ effects: place.of({ range: null, deco: null }) });
		};
	}, [doc, from, to, host]);
	return createPortal(children, host);
}
