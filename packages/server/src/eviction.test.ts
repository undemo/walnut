import { mkdtemp, rm } from "node:fs/promises";
import { setTimeout as wait } from "node:timers/promises";
import { createModels, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { filePath, LibraryClient, RpcClient } from "@leaf/protocol";
import { expect, it, vi } from "vitest";
import { fakeTranslator } from "./fakeTranslation.ts";
import { serve } from "./index.ts";
import { articleZip, createSession } from "./testPaper.ts";
import { Workspace } from "./workspace/workspace.ts";

it("drains disconnected generation and translation under pressure and restores both after eviction", async () => {
	const root = await mkdtemp("/tmp/evict-");
	const fake = fakeTranslator(),
		models = createModels();
	models.setProvider(fake.provider);
	const gate = Promise.withResolvers<void>();
	fake.setResponses([
		async () => {
			await gate.promise;
			return fauxAssistantMessage("生成完成");
		},
		async () => {
			await gate.promise;
			return fauxAssistantMessage('["Echo."]');
		},
	]);
	const stopped = vi.spyOn(Workspace.prototype, "close");
	const server = await serve(
		root,
		0,
		"127.0.0.1",
		undefined,
		undefined,
		models,
		{ grace: 20000, usage: () => 0.95 },
	);
	try {
		const client = new LibraryClient(server.url);
		const file = new Blob([
			await articleZip(
				root,
				String.raw`\documentclass{article}
\begin{document}\null\end{document}`,
			),
		]);
		const open = async (name: string) => {
			const item = await client.importZip(name, file, "");
			if ("entries" in item) throw Error("missing project");
			const url = client.projectUrl(item.id),
				rpc = new RpcClient(url);
			await rpc.call("project.open", { root: "." });
			await rpc.call("history.init", {});
			return { url, rpc };
		};
		const a = await open("Agent"),
			b = await open("Translation");
		const sessionId = await createSession(a.rpc);
		await a.rpc.call("agent.prompt", { sessionId, text: "问候", anchors: [] });
		const path = filePath.parse("draft.tex");
		await b.rpc.call("bilingual.init", {
			direction: "zh-to-en",
			drafts: [{ path, text: "回声。\n" }],
		});
		a.rpc.socket.close();
		b.rpc.socket.close();
		await wait(2200);
		expect(stopped).not.toHaveBeenCalled();
		gate.resolve();
		await vi.waitFor(() => expect(stopped).toHaveBeenCalledTimes(2), {
			timeout: 12000,
		});
		const agent = new RpcClient(a.url),
			paper = new RpcClient(b.url);
		const session = await agent.call("agent.getSession", { sessionId });
		expect(session.runs[0]?.events.at(-1)).toMatchObject({
			type: "end",
			reason: "completed",
		});
		expect((await paper.call("doc.open", { path })).text).toContain("Echo.");
		expect(await paper.call("bilingual.status", { path })).toMatchObject({
			requests: 1,
			unfinished: false,
		});
	} finally {
		gate.resolve();
		await server.close();
		stopped.mockRestore();
		await rm(root, { recursive: true, force: true });
	}
}, 20000);
