import { once } from "node:events";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChangeSet } from "@codemirror/state";
import { filePath, update } from "@leaf/protocol";
import { afterEach, expect, it } from "vitest";
import { Workspace } from "./workspace.ts";

const path = filePath.parse("main.tex");
const clean: Array<() => void> = [];
afterEach(() => {
	for (const f of clean.splice(0).reverse()) f();
});
function project(watcher?: { changed: () => boolean }) {
	const root = mkdtempSync(join(tmpdir(), "leaf-workspace-"));
	clean.push(() => rmSync(root, { recursive: true }));
	writeFileSync(join(root, path), "文🙂章");
	const workspace = new Workspace(root, watcher);
	clean.push(() => workspace.close());
	return workspace;
}
function change(key: string, changes: ChangeSet) {
	return update.parse({ clientID: key, changes: changes.toJSON() });
}
it("publishes accepted edits once and debounces durable UTF-16 writes", () => {
	const w = project(),
		events: string[] = [];
	w.on("change", (e) => events.push(e.origin));
	w.apply("user", {
		path,
		version: 0,
		updates: [change("a", ChangeSet.of({ from: 1, to: 3, insert: "中" }, 4))],
	});
	expect(w.open(path)).toEqual({ text: "文中章", version: 1 });
	expect(readFileSync(join(w.root, path), "utf8")).toBe("文🙂章");
	w.flush();
	expect(readFileSync(join(w.root, path), "utf8")).toBe("文中章");
	expect(events).toEqual(["user"]);
});
it("rejects a stale version and accepts a rebased edit", () => {
	const w = project();
	const a = ChangeSet.of({ from: 0, insert: "甲" }, 4),
		b = ChangeSet.of({ from: 3, insert: "乙" }, 4);
	w.apply("user", { path, version: 0, updates: [change("a", a)] });
	expect(
		w.apply("user", { path, version: 0, updates: [change("b", b)] }).accepted,
	).toBe(false);
	expect(
		w.apply("user", { path, version: 1, updates: [change("b", b.map(a))] })
			.accepted,
	).toBe(true);
	expect(w.open(path)).toEqual({ text: "甲文🙂乙章", version: 2 });
});
it("rejects an invalid batch atomically", () => {
	const w = project(),
		edit = change("a", ChangeSet.of({ from: 0, insert: "新" }, 4));
	expect(() =>
		w.apply("user", { path, version: 0, updates: [edit, edit] }),
	).toThrow();
	expect(w.open(path)).toEqual({ text: "文🙂章", version: 0 });
});
it("merges an external save with an unflushed edit", () => {
	const w = project();
	w.apply("user", {
		path,
		version: 0,
		updates: [change("a", ChangeSet.of({ from: 0, insert: "甲" }, 4))],
	});
	writeFileSync(join(w.root, path), "文🙂章乙");
	w.flush();
	expect(w.open(path)).toEqual({ text: "甲文🙂章乙", version: 2 });
});

it("reconciles an external save when native events are absent", async () => {
	const w = project({ changed: () => false });
	w.open(path);
	const event = once(w, "files");
	writeFileSync(join(w.root, path), "外部🙂");
	expect((await event)[1]).toBe("poll");
	expect(w.open(path)).toEqual({ text: "外部🙂", version: 1 });
});
it("preserves CRLF boundaries through edits", () => {
	const w = project();
	writeFileSync(join(w.root, path), "中\r\n🙂");
	expect(w.open(path).text).toBe("中\n🙂");
	w.apply("user", {
		path,
		version: 0,
		updates: [change("u", ChangeSet.of({ from: 2, insert: "新" }, 4))],
	});
	w.flush();
	expect(readFileSync(join(w.root, path), "utf8")).toBe("中\r\n新🙂");
});
it("saves only the requested document before the debounce expires", () => {
	const w = project();
	const other = filePath.parse("other.tex");
	writeFileSync(join(w.root, other), "文🙂章");
	const saved: string[] = [],
		edits: string[] = [];
	w.on("saved", (p) => saved.push(p));
	w.on("change", (e) => edits.push(e.path));
	for (const p of [path, other])
		w.apply("user", {
			path: p,
			version: 0,
			updates: [change("a", ChangeSet.of({ from: 0, insert: "新" }, 4))],
		});
	expect(readFileSync(join(w.root, path), "utf8")).toBe("文🙂章");
	w.save(path);
	expect(readFileSync(join(w.root, path), "utf8")).toBe("新文🙂章");
	expect(readFileSync(join(w.root, other), "utf8")).toBe("文🙂章");
	expect(saved).toEqual([path]);
	expect(edits).toEqual([path, other]);
	w.flush();
	expect(saved).toEqual([path, other]);
});
it("reports a missing document instead of acknowledging a save", () => {
	const w = project();
	w.open(path);
	rmSync(join(w.root, path));
	expect(() => w.save(path)).toThrow("文件不可用");
});
