import { type EditorState, StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import katex from "katex";
import "katex/dist/katex.min.css";
import { type Formula, formulas } from "./math-ranges.ts";

class MathWidget extends WidgetType {
	constructor(readonly html: string) {
		super();
	}
	eq(other: MathWidget) {
		return this.html === other.html;
	}
	toDOM(view: EditorView) {
		const el = document.createElement("span");
		el.className = "math-preview";
		el.innerHTML = this.html;
		el.addEventListener("mousedown", (event) => {
			event.preventDefault();
			const anchor = view.posAtDOM(el) + 1;
			view.dispatch({ selection: { anchor } });
			view.focus();
		});
		return el;
	}
}
export function formulaHtml({ tex, display }: Formula) {
	const body =
		display && tex.includes("\\label") ? `\\def\\label#1{}${tex}` : tex;
	return katex.renderToString(body, {
		displayMode: display,
		throwOnError: true,
		trust: false,
	});
}
function render(formula: Formula) {
	try {
		return Decoration.replace({ widget: new MathWidget(formulaHtml(formula)) });
	} catch {
		return null;
	}
}
type Cache = Map<string, Decoration | null>;
function compile(text: string, previous?: Cache) {
	const cache: Cache = new Map();
	const spans = formulas(text).flatMap((formula) => {
		const key = Number(formula.display) + formula.tex;
		if (!cache.has(key))
			cache.set(
				key,
				previous?.has(key) ? (previous.get(key) ?? null) : render(formula),
			);
		const mark = cache.get(key);
		return mark ? [mark.range(formula.from, formula.to)] : [];
	});
	return { cache, spans };
}
function select(state: EditorState, parsed: ReturnType<typeof compile>) {
	const visible = parsed.spans.filter(
		({ from, to }) =>
			!state.selection.ranges.some((r) => r.from < to && r.to > from),
	);
	return { ...parsed, decorations: Decoration.set(visible) };
}
export const mathPreview = StateField.define({
	create: (state) => select(state, compile(state.doc.toString())),
	update(previous, tr) {
		if (!tr.docChanged && !tr.selection) return previous;
		return select(
			tr.state,
			tr.docChanged ? compile(tr.newDoc.toString(), previous.cache) : previous,
		);
	},
	provide: (field) =>
		EditorView.decorations.from(field, (state) => state.decorations),
});
