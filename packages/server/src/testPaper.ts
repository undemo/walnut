import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ChangeSet } from "@codemirror/state";
import {
	createModels,
	fauxAssistantMessage,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	type FilePath,
	type HistoryEntry,
	type RestoreRequest,
	RpcClient,
	update,
	upload,
} from "@leaf/protocol";
import { expect } from "vitest";
import { fakeTranslation, fakeTranslator } from "./fakeTranslation.ts";
import { serve } from "./index.ts";

export function answer({ messages }: TranscriptContext) {
	const user = messages.at(-1);
	if (user?.role !== "user" || typeof user.content !== "string")
		throw new Error("expected text");
	return fauxAssistantMessage(fakeTranslation(user.content));
}

export async function start(root: string, authorized = true, idle?: number) {
	const models = createModels();
	const fake = fakeTranslator();
	if (authorized) models.setProvider(fake.provider);
	fake.setResponses(Array.from({ length: 120 }, () => answer));
	const server = await serve(root, 0, "127.0.0.1", undefined, idle, models);
	const rpc = new RpcClient(server.url);
	await rpc.call("project.open", { root: "." });
	await rpc.call("history.init", {});
	return { rpc, server, fake };
}

export async function stop(s: Awaited<ReturnType<typeof start>>) {
	s.rpc.socket.close();
	await s.server.close();
}
/** Build a wrapped ZIP in a temporary directory without committing. */
export async function articleZip(
	root: string,
	source: string,
	alternate?: string,
) {
	const src = join(root, ".src");
	const git = (...args: string[]) => execFileSync("git", ["-C", src, ...args]);
	execFileSync("git", ["init", "-q", src]);
	await writeFile(join(src, "paper.tex"), source);
	if (alternate) await writeFile(join(src, "alternate.tex"), alternate);
	git("add", ".");
	const tree = git("write-tree").toString().trim();
	return git("archive", "--format=zip", "--prefix=wrap/", tree);
}

export async function project() {
	const root = await mkdtemp("/tmp/p6-zh-");
	await writeFile(
		join(root, "main.tex"),
		"\\documentclass{article}\n\\begin{document}\nTest\n\\end{document}\n",
	);
	execFileSync("git", ["init", "-q", root]);
	return root;
}
export async function createSession(rpc: RpcClient) {
	const {
		models: [model],
	} = await rpc.call("agent.listModels", {});
	if (!model) throw Error("missing model");
	const {
		session: { id: sessionId },
	} = await rpc.call("agent.createSession", { model, thinking: "off" });
	return sessionId;
}

export function post(url: URL, name: string, data: Buffer, dir?: string) {
	const u = new URL(url);
	u.pathname = "/assets";
	u.searchParams.set("name", name);
	if (dir !== undefined) u.searchParams.set("dir", dir);
	return fetch(u, {
		method: "POST",
		headers: { "Content-Type": "application/octet-stream" },
		body: new Uint8Array(data),
	});
}
export async function send(url: URL, name: string) {
	const response = await post(
		url,
		name,
		await readFile(join("fixtures/assets", name)),
	);
	const result = await response.json();
	expect(response.status, JSON.stringify(result)).toBe(201);
	return upload.parse(result);
}

export async function restore(
	rpc: RpcClient,
	entry: HistoryEntry["id"],
	scope: RestoreRequest["scope"],
) {
	const { currentTree } = await rpc.call("history.diff", {
		from: entry,
		to: "current",
	});
	if (!currentTree) throw Error("missing tree");
	return rpc.call("history.restore", { currentTree, entry, scope });
}

export async function edit(
	rpc: RpcClient,
	path: FilePath,
	before: string,
	insert: string,
) {
	const { text, version } = await rpc.call("doc.open", { path });
	const from = text.indexOf(before);
	if (from < 0) throw Error(`missing ${before}`);
	const changes = ChangeSet.of(
		{ from, to: from + before.length, insert },
		text.length,
	).toJSON();
	const result = await rpc.call("doc.push", {
		path,
		version,
		updates: [update.parse({ clientID: "user", changes })],
	});
	expect(result.accepted).toBe(true);
}
