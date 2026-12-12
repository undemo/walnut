import { execFileSync } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { ChangeSet } from "@codemirror/state";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { type FilePath, RpcClient, update } from "@leaf/protocol";
import { expect } from "vitest";
import { fakeTranslation } from "./fakeTranslation.ts";
import { serve } from "./index.ts";

export function answer({ messages }: TranscriptContext) {
	const user = messages.at(-1);
	if (user?.role !== "user" || typeof user.content !== "string")
		throw new Error("expected text");
	return fauxAssistantMessage(fakeTranslation(user.content));
}

export async function start(root: string, authorized = true, idle?: number) {
	const models = createModels();
	const fake = fauxProvider({ tokensPerSecond: 100000 });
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
export async function project() {
	const root = await mkdtemp("/tmp/p6-zh-");
	await writeFile(
		join(root, "main.tex"),
		"\\documentclass{article}\n\\begin{document}\nTest\n\\end{document}\n",
	);
	execFileSync("git", ["init", "-q", root]);
	return root;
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
