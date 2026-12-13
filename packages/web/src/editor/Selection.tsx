import { useEffect, useState } from "react";
import { useStore } from "zustand";
import type { DocumentSession } from "../document.ts";
import { label } from "../shell/keys.ts";
import { useStudio } from "../shell/workspace.ts";
import { Inline } from "./Inline.tsx";

function selectedLine(doc: DocumentSession) {
	const { selection, doc: text } = doc.view.state;
	if (doc.view.hasFocus && !selection.main.empty)
		return text.lineAt(selection.main.to).to;
}
function useDrag(doc: DocumentSession) {
	const [pos, set] = useState<number>();
	useEffect(() => {
		const abort = new AbortController();
		const options = { signal: abort.signal, capture: true };
		let timer: ReturnType<typeof setTimeout>;
		function cancel(e: Event) {
			if (e.target instanceof Element && e.target.closest(".source-bar"))
				return;
			clearTimeout(timer);
			set(undefined);
		}
		doc.view.contentDOM.addEventListener(
			"mousedown",
			(e) => {
				if (e.button || e.shiftKey || !doc.path.endsWith(".tex")) return;
				window.addEventListener(
					"mouseup",
					(end) => {
						if (
							Math.hypot(e.clientX - end.clientX, e.clientY - end.clientY) < 4
						)
							return;
						timer = setTimeout(() => set(selectedLine(doc)), 300);
					},
					{ ...options, once: true },
				);
			},
			options,
		);
		for (const event of "keydown copy blur beforeinput pointerdown".split(" "))
			window.addEventListener(event, cancel, options);
		return () => {
			abort.abort();
			clearTimeout(timer);
		};
	}, [doc]);

	return [pos, set] as const;
}
export function SelectionBar({ doc }: { doc: DocumentSession }) {
	const studio = useStudio();
	const { ws } = studio;
	const keys = useStore(studio.prefs.state, (s) => s.keys);
	const [pos, set] = useDrag(doc);
	if (pos === undefined || pos > doc.view.state.doc.length) return null;
	function run(action: () => void) {
		set(undefined);
		action();
	}
	return (
		<Inline doc={doc} from={pos}>
			<div className="micro source-bar">
				<button
					onMouseDown={(e) => e.preventDefault()}
					type="button"
					onClick={() => run(() => studio.run("agent"))}
				>
					问 Agent <kbd>{label("agent", keys)}</kbd>
				</button>
				<button
					onMouseDown={(e) => e.preventDefault()}
					type="button"
					onClick={() => run(() => studio.run("forward"))}
				>
					跳 PDF
				</button>
				<button
					onMouseDown={(e) => e.preventDefault()}
					type="button"
					onClick={() =>
						run(() => ws.agent.selections.editor(doc, 0, doc.view.state))
					}
				>
					固定到 Agent
				</button>
			</div>
		</Inline>
	);
}
