import { randomUUID } from "node:crypto";
import { diff } from "@codemirror/merge";
import { ChangeSet, Text } from "@codemirror/state";
import {
	type DocUpdates,
	LeafError,
	type Update,
	update,
} from "@leaf/protocol";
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
export function externalUpdate(doc: Document, source: string) {
	const { text, newline } = diskText(source);
	doc.newline = newline;
	if (text === doc.disk) return;
	const changes = difference(doc.disk, text).map(
		difference(doc.disk, doc.text.toString()),
	);
	doc.disk = text;
	return update.parse({
		clientID: `external-${randomUUID()}`,
		changes: changes.toJSON(),
	});
}
export function difference(old: string, next: string) {
	return ChangeSet.of(edits(old, next, 0), old.length);
}
export function edits(old: string, next: string, offset: number) {
	return diff(old, next).map((c) => ({
		from: offset + c.fromA,
		to: offset + c.toA,
		insert: next.slice(c.fromB, c.toB),
	}));
}
export function publishedChanges(
	doc: Document,
	path: DocUpdates["path"],
	bytes: Buffer,
	paired: boolean,
): DocUpdates | undefined {
	const { text, newline } = diskText(bytes.toString("utf8"));
	const changes = difference(doc.text.toString(), text);
	doc.disk = text;
	doc.newline = newline;
	if (changes.empty) return;
	const origin = paired
		? path.startsWith(".leaf/zh/")
			? "translator"
			: "agent"
		: "history";
	const updates = [
		update.parse({
			clientID: `${origin}-${randomUUID()}`,
			changes: changes.toJSON(),
		}),
	];
	advance(doc, updates);
	return { path, version: doc.version, updates, origin };
}
