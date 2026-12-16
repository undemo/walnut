import { Decoration } from "@codemirror/view";
import type { Diagnostic } from "@leaf/protocol";
import { useEffect, useLayoutEffect } from "react";
import { useStore } from "zustand";
import type { DocumentSession } from "../document.ts";
import { markLayer } from "../patch-marks.ts";
import { CopyDetail } from "../shell/CopyDetail.tsx";
import { useStudio } from "../shell/workspace.ts";
import { Inline } from "./Inline.tsx";
export const problems = markLayer();

export function useDiagnostics() {
	const { ws, state } = useStudio();
	const diagnostics = useStore(ws.store, (s) =>
		s.editing || s.frame?.missingResource || s.frame?.stage === "live"
			? undefined
			: s.frame?.diagnostics,
	);
	useEffect(() => {
		const errors = diagnostics?.filter((d) => d.severity === "error") ?? [];
		if (!errors.length) {
			if (state.getState().errors.length)
				state.setState({ errors: [], explained: null });
			return;
		}
		const timer = setTimeout(
			() => state.setState({ errors, explained: null }),
			550,
		);
		return () => clearTimeout(timer);
	}, [state, diagnostics]);
}
function lines(errors: Diagnostic[], doc: DocumentSession) {
	const text = doc.view.state.doc;
	return new Set(
		errors
			.filter((d) => d.path === doc.path && d.line <= text.lines)
			.map((d) => text.line(d.line).from),
	);
}
export function Errors({ doc }: { doc: DocumentSession }) {
	const { state } = useStudio();
	const errors = useStore(state, (s) => s.errors);
	const explained = useStore(state, (s) => s.explained);
	useLayoutEffect(() => {
		const dot = Decoration.line({ class: "problem" });
		const ranges = Array.from(lines(errors, doc), (pos) => dot.range(pos));
		doc.view.dispatch({ effects: problems.set(Decoration.set(ranges, true)) });
	}, [doc, errors]);
	if (
		!explained ||
		explained.path !== doc.path ||
		explained.line > doc.view.state.doc.lines
	)
		return null;
	return (
		<Inline doc={doc} from={doc.view.state.doc.line(explained.line).to}>
			<aside className="explanation">
				<small>
					第 {explained.line} 行 · {errors.indexOf(explained) + 1}/
					{errors.length}
				</small>
				<CopyDetail diagnostic={explained}>{explained.message}</CopyDetail>
				{explained.raw !== explained.message && (
					<details>
						<summary>编译器原文</summary>
						<CopyDetail diagnostic={explained}>{explained.raw}</CopyDetail>
					</details>
				)}
			</aside>
		</Inline>
	);
}
