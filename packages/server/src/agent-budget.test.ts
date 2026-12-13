import { execFileSync } from "node:child_process";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import { AgentSession } from "@leaf/agent";

import { expect, test } from "vitest";
import { AgentFiles } from "./services/agentFiles.ts";
import { sourceBlocks } from "./services/agentSource.ts";
import { Workspace } from "./workspace/workspace.ts";

function measure(context: TranscriptContext) {
	const system = context.messages[0];
	if (system?.role !== "system" || typeof system.content !== "string")
		throw new Error("missing system");
	const tools = JSON.stringify(system.toolsAdded);
	const results = context.messages.flatMap((m) =>
		m.role === "toolResult" && m.content[0]?.type === "text"
			? [m.content[0].text]
			: [],
	);
	const [outline = "", section = "", read = ""] = results;
	expect(outline).toContain("横向布点");
	expect(read).toContain("靠岸容易作业");
	expect(read).toContain("断面加权");
	expect(section).toContain("横向布点");
	expect(section).toContain("靠岸容易作业");
	expect(section).toContain("断面加权");
	expect(section.length).toBeLessThanOrEqual(2400);
	expect(system.content.length + tools.length).toBeLessThanOrEqual(3200);
	expect(outline.length).toBeLessThanOrEqual(3600);
	expect(read.length).toBeLessThanOrEqual(2400);
	console.log(
		JSON.stringify({
			prompt: system.content.length,
			tools: tools.length,
			outline: outline.length,
			read: read.length,
			section: section.length,
		}),
	);
}

function questions(blocks: Awaited<ReturnType<typeof sourceBlocks>>) {
	const ids = blocks
		.filter((b) => b.path === "sections/study3.tex" && b.kind === "paragraph")
		.slice(0, 2)
		.map((b) => b.id);
	const title = blocks.find(
		(b) => b.path === "sections/study3.tex" && b.kind === "heading",
	);
	if (!title) throw Error("missing title");
	return [
		fauxToolCall("outline", {}),
		fauxToolCall("read_blocks", { ids: [title.id] }),
		fauxToolCall("read_blocks", { ids }),
	].map((call) => fauxAssistantMessage(call, { stopReason: "toolUse" }));
}
async function ask(ws: Workspace) {
	const blocks = await sourceBlocks(ws);
	const models = createModels();
	const faux = fauxProvider();
	models.setProvider(faux.provider);
	let request: TranscriptContext | undefined;
	faux.setResponses([
		...questions(blocks),
		(context) => {
			request = context;
			return fauxAssistantMessage("横向布点");
		},
	]);
	const { provider, id } = faux.getModel();
	const session = await AgentSession.create(
		ws.root,
		{ provider, id },
		{ models, publish: () => {} },
	);
	await session.prompt("第三章讲了什么", [], {
		files: new AgentFiles(ws),
		blocks: async () => blocks,
		current: () => null,
		propose: async () => {
			throw new Error("问答不应修改论文");
		},
	});
	await session.waitForIdle();
	expect(faux.state.callCount).toBe(4);
	if (!request) throw new Error("missing request");
	measure(request);
}

test("zh-thesis: bound prompt and tool output sizes in actual pi requests", async () => {
	const root = await mkdtemp(join(tmpdir(), "leaf-budget-"));
	try {
		await cp("fixtures/zh-thesis", root, { recursive: true });
		execFileSync("git", ["init", "-q", root]);
		const ws = new Workspace(root);
		try {
			await ask(ws);
		} finally {
			await ws.close();
		}
	} finally {
		await rm(root, { force: true, recursive: true });
	}
});
