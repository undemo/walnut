import {
	HighlightStyle,
	StreamLanguage,
	syntaxHighlighting,
} from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { Compartment } from "@codemirror/state";
import type { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { mathPreview } from "../math.ts";

const math = new Compartment();
export const latex = [
	StreamLanguage.define(stex),
	syntaxHighlighting(
		HighlightStyle.define([
			{ tag: [tags.tagName, tags.keyword, tags.meta], color: "var(--tok-cmd)" },
			{
				tag: [tags.atom, tags.string, tags.number, tags.heading],
				color: "var(--tok-arg)",
			},
			{ tag: tags.comment, color: "var(--tok-com)", fontStyle: "italic" },
		]),
	),
	math.of(mathPreview),
];

export function configureMath(view: EditorView, enabled: boolean) {
	if (!!view.state.field(mathPreview, false) !== enabled)
		view.dispatch({ effects: math.reconfigure(enabled ? mathPreview : []) });
}
