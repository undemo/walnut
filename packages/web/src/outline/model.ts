import type { Block } from "@leaf/protocol";
import { useEffect } from "react";
import { useStore } from "zustand";
import type { DocumentSession } from "../document.ts";
import type { WorkspaceView } from "../store.ts";

export interface Heading extends Block {
	raw: string;
	title: string;
	level: number;
}
const commands = ["part", "chapter", "section", "subsection", "subsubsection"];
function extract(text: string) {
	return /^\\(part|chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]]*\])?\{([\s\S]*)\}/.exec(
		text,
	);
}
function headings(doc: DocumentSession, blocks: Block[]): Heading[] {
	return blocks
		.filter((b) => b.kind === "heading")
		.map((b) => {
			const raw = doc.view.state.doc
				.sliceString(b.range.from, b.range.to)
				.trim();
			const match = extract(raw);
			return {
				...b,
				raw,
				title: match?.[2] ?? raw,
				level: commands.indexOf(match?.[1] ?? ""),
			};
		});
}
function outline(doc: DocumentSession, blocks: Block[], previous: Heading[]) {
	const current = headings(doc, blocks);
	// An incomplete TeX group can make the server merge an unchanged heading into a paragraph.
	const merged = previous.filter(
		(h) =>
			h.path === doc.path &&
			blocks.some(
				(b) => b.kind === "paragraph" && b.range.from === h.range.from,
			) &&
			doc.view.state.doc.sliceString(h.range.from, h.range.to).trim() === h.raw,
	);

	return [...current, ...merged].sort((a, b) => a.range.from - b.range.from);
}
export function useBlocks(ws: WorkspaceView) {
	const doc = useStore(ws.store, (s) => s.active);
	const version = useStore(ws.store, (s) => s.currentVersion);

	useEffect(() => {
		if (!doc?.path.endsWith(".tex")) return;
		const abort = new AbortController();
		const id = setTimeout(() => {
			if (!doc.synced) return;
			void ws.rpc
				.call(
					"doc.blocks",
					{ path: doc.path, version: doc.version },
					abort.signal,
				)
				.then((r) => {
					if (!abort.signal.aborted && doc.synced && r.version === doc.version)
						ws.store.setState((s) => ({
							blocks: r.blocks,
							headings: outline(doc, r.blocks, s.headings),
						}));
				})
				.catch((e) => {
					if (!abort.signal.aborted && doc.synced && doc.version === version)
						ws.fault(e);
				});
		}, 120);
		return () => {
			clearTimeout(id);
			abort.abort();
		};
	}, [ws, doc, version]);
}
export function useOutline(ws: WorkspaceView) {
	const doc = useStore(ws.store, (s) => s.active);
	const items = useStore(ws.store, (s) => s.headings);
	const data = useStore(ws.bilingual.state, (s) => s.data);
	const shadow = useStore(ws.bilingual.state, (s) => s.shadow);
	function chinese(h: Heading) {
		const part = data?.entries.find((e) => e.en?.id === h.id)?.zh;
		if (part && shadow && shadow.version === data?.shadow?.version) {
			const raw = shadow.view.state.doc
				.sliceString(part.range.from, part.range.to)
				.trim();
			return { title: extract(raw)?.[2] ?? raw, from: part.range.from };
		}
	}
	function jump(h: Heading) {
		if (doc) {
			const translated = chinese(h);
			if (translated) shadow?.select(translated.from, translated.from);
			ws.activateSource();
			doc.select(h.range.from, h.range.from);
			ws.locations.forward();
		}
	}
	return { items, jump, chinese, dual: !!shadow };
}
