import { diff } from "@codemirror/merge";
import { ChangeSet, Text } from "@codemirror/state";
import { LeafError, type Update } from "@leaf/protocol";
export interface Document {
	text: Text;
	version: number;
	disk: string;
	newline: string;
}
export function openDocument(source: string): Document {
	const { text, newline } = diskText(source);
	return { text: Text.of(text.split("\n")), version: 0, disk: text, newline };
}
/** Validate a whole batch before publishing any part of it. */
export function advance(doc: Document, updates: Update[]) {
	let text = doc.text;
	try {
		for (const item of updates)
			text = ChangeSet.fromJSON(item.changes).apply(text);
	} catch {
		throw new LeafError("invalid_params", "修改范围与文档不符");
	}
	doc.text = text;
	doc.version += updates.length;
}
/** CodeMirror represents each logical line break with a single code unit. */
export function diskText(source: string) {
	return {
		text: source.replace(/\r\n?/g, "\n"),
		newline: source.includes("\r\n") ? "\r\n" : "\n",
	};
}
export function difference(old: string, next: string) {
	return ChangeSet.of(
		diff(old, next).map((change) => ({
			from: change.fromA,
			to: change.toA,
			insert: next.slice(change.fromB, change.toB),
		})),
		old.length,
	);
}
