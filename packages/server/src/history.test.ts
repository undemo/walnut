import { execFileSync } from "node:child_process";
import {
	cp,
	mkdtemp,
	readFile,
	rm,
	truncate,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ChangeSet } from "@codemirror/state";
import {
	type DocUpdates,
	filePath,
	type HistoryEntry,
	type RestoreRequest,
	RpcClient,
	update,
} from "@leaf/protocol";
import { expect, it } from "vitest";
import { serve } from "./index.ts";

const path = filePath.parse("sections/study4.tex");
type Id = HistoryEntry["id"];
function git(root: string, ...args: string[]) {
	return execFileSync("git", args, { encoding: "utf8", cwd: root }).trim();
}
async function restore(
	rpc: RpcClient,
	entry: Id,
	scope: RestoreRequest["scope"],
) {
	const { currentTree } = await rpc.call("history.diff", {
		from: entry,
		to: "current",
	});
	if (!currentTree) throw Error("missing tree");
	return rpc.call("history.restore", { currentTree, entry, scope });
}

async function twoEdits(rpc: RpcClient) {
	const { text, version } = await rpc.call("doc.open", { path });
	const changes = ChangeSet.of(
		["H22bA", "H22cA"].map((mark) => ({
			from: text.indexOf(mark) + 7,
			insert: "仍",
		})),
		text.length,
	);
	const updates = [
		update.parse({ clientID: "writer", changes: changes.toJSON() }),
	];
	expect(await rpc.call("doc.push", { path, version, updates })).toEqual({
		accepted: true,
	});
	return text;
}

async function checkBlocks(rpc: RpcClient, entry: Id, observer: RpcClient) {
	const seen: DocUpdates[] = [];
	observer.on("doc.updates", (e) => seen.push(e));
	await observer.call("doc.open", { path });
	const text = await twoEdits(rpc);
	const edited = await rpc.call("doc.open", { path });
	const { files } = await rpc.call("history.diff", {
		from: entry,
		to: "current",
		path,
	});
	const target = files[0]?.blocks.find((b) => b.before?.text.includes("H22cA"));
	if (!target?.restore) throw Error("missing block");
	const restored = await restore(rpc, entry, target.restore);
	expect((await rpc.call("doc.open", { path })).text).toBe(
		text.replace("H22bA} ", "H22bA} 仍"),
	);
	expect(await observer.call("doc.open", { path })).toMatchObject({
		version: edited.version + 1,
	});
	expect(seen.at(-1)?.origin).toBe("history");
	const stale = {
		path,
		version: edited.version,
		updates: [{ clientID: "other", changes: [edited.text.length] }],
	};
	expect(await observer.call("doc.push", stale)).toEqual({ accepted: false });
	if (!restored.undo) throw Error("missing undo");
	expect(
		(await rpc.call("history.restore", { undo: restored.undo })).undo,
	).toBeNull();
	expect((await rpc.call("doc.open", { path })).text).toBe(edited.text);
	await restore(rpc, entry, { path });
	expect((await rpc.call("doc.open", { path })).text).toBe(text);
}

async function checkProject(root: string, rpc: RpcClient, entry: Id) {
	const image = join(root, "figures/profile.png"),
		old = join(root, "old.txt"),
		extra = join(root, "extra.txt");
	const previous = await readFile(image);
	const next = Buffer.concat([previous, Buffer.from([0, 255])]);
	await writeFile(image, next);
	await writeFile(extra, "extra");
	await rm(old);
	const ignored = join(root, "main.log");
	await writeFile(ignored, "untouched");
	const before = await restore(rpc, entry, "project");
	expect(await readFile(image)).toEqual(previous);
	expect(await readFile(old, "utf8")).toBe("original");
	await expect(readFile(extra)).rejects.toMatchObject({ code: "ENOENT" });
	if (!before.undo) throw Error("missing undo");
	await rpc.call("history.restore", { undo: before.undo });
	expect(await readFile(extra, "utf8")).toBe("extra");
	expect(await readFile(image)).toEqual(next);
	expect(await readFile(ignored, "utf8")).toBe("untouched");
	await expect(readFile(old)).rejects.toMatchObject({ code: "ENOENT" });
	await restore(rpc, entry, { path: "old.txt" });
	await restore(rpc, entry, { path: "extra.txt" });
	expect(await readFile(old, "utf8")).toBe("original");
	await expect(readFile(extra)).rejects.toMatchObject({ code: "ENOENT" });
	await truncate(old, 51 * 1024 * 1024);
	await expect(restore(rpc, entry, { path: "old.txt" })).rejects.toMatchObject({
		code: "history_too_large",
	});
	await restore(rpc, entry, "project");
	expect(
		(await rpc.call("project.open", { root: "." })).repository.oversized,
	).toContain("old.txt");
}

it("publishes reversible restores through real clients without moving the branch", async () => {
	const root = await mkdtemp(join(tmpdir(), "leaf-history-"));
	await cp("fixtures/zh-thesis", root, { recursive: true });
	await writeFile(join(root, "old.txt"), "original");
	const server = await serve(root);
	const rpc = new RpcClient(server.url),
		observer = new RpcClient(server.url);
	try {
		expect(
			(await rpc.call("project.open", { root: "." })).repository.state,
		).toBe("missing");
		await rpc.call("history.init", {});
		const first = await rpc.call("history.createMilestone", { name: "初稿" });
		expect(git(root, "status", "--short")).toBe("");
		await checkBlocks(rpc, first.id, observer);
		await checkProject(root, rpc, first.id);
		expect(git(root, "log", "--format=%s")).toBe("初稿");
		expect(git(root, "rev-parse", "HEAD")).toBe(first.id);
		const list = await rpc.call("history.list", {});
		expect(list.entries).toEqual([first]);
	} finally {
		rpc.socket.close();
		observer.socket.close();
		await server.close();
		await rm(root, { recursive: true, force: true });
	}
}, 30000);
