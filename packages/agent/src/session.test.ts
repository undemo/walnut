import { randomUUID } from "node:crypto";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	symlink,
	writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxText,
	fauxThinking,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import {
	type AgentEvent,
	agentEvent,
	blockId,
	filePath,
	patchId,
	runId,
} from "@leaf/protocol";
import type { WorkspacePort } from "@leaf/workspace-port";
import { afterEach, expect, test, vi } from "vitest";
import { systemPrompt } from "./context.ts";
import { AgentSession, listModels } from "./index.ts";

const anchor = {
	path: filePath.parse("paper.tex"),
	blockId: blockId.parse("b_00000000000000000000000001"),
	quote: "这是原文",
	prefix: "前文",
	suffix: "后文",
};
const selection = { anchor, before: anchor.quote };
const roots: string[] = [];
afterEach(async () => {
	for (const path of roots.splice(0))
		await rm(path, { recursive: true, force: true });
});

function workspace(session: AgentSession): WorkspacePort {
	return {
		files: { list: vi.fn(), image: vi.fn(), view: vi.fn(), text: vi.fn() },
		blocks: async () => [],
		current: () => null,
		async propose(target, { after }) {
			if (!("anchor" in target)) throw new Error("expected selected span");
			const id = patchId.parse(randomUUID());
			await session.record({
				id,
				sessionId: session.session.id,
				createdAt: Date.now(),
				origin: "agent",
				...target,
				after,
				status: "proposed",
			});
			return id;
		},
	};
}

async function setup(onEvent?: (event: AgentEvent) => void) {
	const root = await mkdtemp(join(tmpdir(), "leaf-p5-"));
	roots.push(root);
	const models = createModels();
	const faux = fauxProvider({ tokenSize: { min: 1, max: 1 } });
	models.setProvider(faux.provider);
	const events: AgentEvent[] = [];
	const runtime = {
		models,
		publish: ({ event }: { event: AgentEvent }) => {
			events.push(agentEvent.parse(event));
			onEvent?.(event);
		},
	};
	const { provider, id } = faux.getModel();
	const session = await AgentSession.create(root, { provider, id }, runtime);
	const port = workspace(session);
	const dir = join(root, ".leaf/sessions");
	return {
		root,
		faux,
		events,
		runtime,
		session,
		port,
		dir,
		path: join(dir, `${session.session.id}.jsonl`),
	};
}
test("keeps one fixed system suffix across turns and restarts without copying it into history", async () => {
	const { root, faux, runtime, session, port } = await setup();
	const stream = vi.spyOn(runtime.models, "streamSimple");
	faux.setResponses(
		Array.from({ length: 4 }, () => fauxAssistantMessage("好")),
	);
	const first = await AgentSession.create(
		root,
		session.session.model,
		runtime,
		"优先中文",
	);
	expect(first.session).not.toHaveProperty("instructions");
	await first.prompt("一", [], port);
	await first.waitForIdle();
	const other = await AgentSession.create(
		root,
		session.session.model,
		runtime,
		"优先英文",
	);
	const restored = (await AgentSession.load(root, runtime)).find(
		(s) => s.session.id === first.session.id,
	);
	if (!restored) throw Error("missing session");
	for (const item of [other, restored, session]) {
		await item.prompt("二", [], port);
		await item.waitForIdle();
	}
	const prompts = stream.mock.calls.map(
		([, context]) => context.messages[0]?.content,
	);
	expect(prompts).toEqual(
		["优先中文", "优先英文", "优先中文", ""].map((s) =>
			s ? `${systemPrompt}\n\n${s}` : systemPrompt,
		),
	);
	for (const [, context] of stream.mock.calls)
		expect(JSON.stringify(context.messages.slice(1))).not.toContain("优先");
});
const proposal = () =>
	fauxAssistantMessage(
		fauxToolCall("propose_edit", { selection: 1, after: "原文" }),
		{ stopReason: "toolUse" },
	);

test("pi runs tools, streams text and restores the transcript and patch after restart", async () => {
	const { root, faux, events, runtime, session, port, dir, path } =
		await setup();
	expect(await listModels(runtime.models)).toMatchObject([
		{ id: faux.getModel().id },
	]);
	faux.setResponses([
		proposal(),
		fauxAssistantMessage([
			fauxThinking("隐藏推理"),
			fauxText("已提议修改，请在卡片中审阅。"),
		]),
	]);
	await session.prompt("精简", [selection], port);
	await session.waitForIdle();
	expect(events.at(-1)).toMatchObject({
		type: "end",
		reason: "completed",
		usage: { requests: 2 },
	});
	expect(events.filter((e) => e.type === "text").length).toBeGreaterThan(1);
	expect(events.map((e) => e.type)).toContain("patch");
	expect(session.patches.size).toBe(1);
	expect(await readFile(join(dir, ".gitignore"), "utf8")).toBe("*\n");
	expect(await readFile(path, "utf8")).not.toContain("隐藏推理");
	const [restored] = await AgentSession.load(root, runtime);
	if (!restored) throw new Error("missing session");
	expect(restored.patches).toEqual(session.patches);
	expect(restored.snapshot().runs).toEqual(session.snapshot().runs);
	await continueChat(restored, faux, port);
	expect(events.at(-1)).toMatchObject({ reason: "completed" });
});

async function continueChat(
	restored: AgentSession,
	faux: ReturnType<typeof fauxProvider>,
	port: WorkspacePort,
) {
	let transcript = "";
	faux.setResponses([
		(context, options) => {
			transcript = JSON.stringify(context.messages);
			expect(options?.cacheRetention).toBe("short");
			expect(context.messages.filter((m) => m.role === "system")).toHaveLength(
				1,
			);
			return fauxAssistantMessage("继续");
		},
	]);
	await restored.prompt("接着说", [], port);
	await restored.waitForIdle();
	expect(transcript).toContain("已提议");
	expect(transcript).toContain(anchor.quote);
	expect(restored.snapshot().runs).toHaveLength(2);
}

test("busy guard, abort and retention of a previous proposal", async () => {
	const f = await setup((e) => {
		if (e.type === "text") {
			const id = f.session.snapshot().runs.at(-1)?.runId;
			if (id) f.session.abort(id);
		}
	});
	f.faux.setResponses([proposal(), fauxAssistantMessage("继续".repeat(120))]);
	const start = f.session.prompt("试试", [selection], f.port);
	await expect(
		f.session.configure(f.session.session.model, "high"),
	).rejects.toMatchObject({ code: "session_busy" });
	await expect(f.session.prompt("并发", [], f.port)).rejects.toMatchObject({
		code: "session_busy",
	});
	await start;
	f.session.abort(runId.parse(randomUUID()));
	await f.session.waitForIdle();
	expect(f.events.at(-1)).toMatchObject({ type: "end", reason: "aborted" });
	expect(f.session.patches.size).toBe(1);
	expect(f.session.session.running).toBe(false);
});

test("replays config after a model switch, preserves earlier turns and updates tools", async () => {
	const { root, runtime, session, faux, port, path } = await setup();
	faux.setResponses([fauxAssistantMessage("上一轮")]);
	await session.prompt("第一轮", [], port);
	await session.waitForIdle();
	const next = fauxProvider({
		provider: "second",
		models: [{ id: "reason", reasoning: true, input: ["text"] }],
	});
	runtime.models.setProvider(next.provider);
	const model = { provider: "second", id: "reason" };
	await session.configure(model, "low");
	await session.configure(model, "high");
	expect(await readFile(path, "utf8")).toContain('"type":"config"');
	const [loaded] = await AgentSession.load(root, runtime);
	if (!loaded) throw Error("missing session");
	expect(loaded.session).toMatchObject({ model, thinking: "high" });
	let transcript = "",
		level: string | undefined;
	next.setResponses([
		(context, options) => {
			transcript = JSON.stringify(context.messages);
			level = options?.reasoning;
			return fauxAssistantMessage("下轮");
		},
	]);
	await loaded.prompt("继续", [], port);
	await loaded.waitForIdle();
	expect(transcript).toContain("上一轮");
	expect(transcript).not.toContain('"name":"view_image"');
	expect(level).toBe("high");
});
test("compacts once past 128K tokens and replays the same prefix after restart", async () => {
	const { root, faux, runtime, session, port } = await setup();
	const stream = vi.spyOn(runtime.models, "streamSimple");
	faux.setResponses([
		fauxAssistantMessage("好"),
		fauxAssistantMessage("好"),
		fauxAssistantMessage("旧对话摘要"),
		fauxAssistantMessage("好"),
		fauxAssistantMessage("好"),
	]);
	// Selected text is the only unbounded part of a question.
	for (const before of ["旧".repeat(500_000), "近".repeat(100_000), ""]) {
		await session.prompt("问", before ? [{ anchor, before }] : [], port);
		await session.waitForIdle();
	}
	const [restored] = await AgentSession.load(root, runtime);
	if (!restored) throw Error("missing session");
	await restored.prompt("四", [], port);
	await restored.waitForIdle();
	const roles = (i: number) =>
		stream.mock.calls[i]?.[1].messages.map((m) =>
			m.role === "user"
				? JSON.stringify(m.content)
						.replace(/[^\p{Script=Han}]/gu, "")
						.slice(0, 4)
				: m.role,
		);
	expect(roles(3)).toEqual([
		"system",
		"此前对话",
		"问本轮选",
		"assistant",
		"问",
	]);
	expect(roles(4)).toEqual([...(roles(3) ?? []), "assistant", "四"]);
	expect(stream.mock.calls[2]?.[1].systemPrompt).toContain("摘要");
});
test("legacy logs default to off and zero usage details", async () => {
	const { root, runtime, path, session, faux, port } = await setup();
	faux.setResponses([fauxAssistantMessage("ok")]);
	await session.prompt("hello", [], port);
	await session.waitForIdle();
	const old = (await readFile(path, "utf8"))
		.replace(',"thinking":"off"', "")
		.replace(/,"context":\d+/, "")
		.replace(/,"cost":0\b/, "");
	await writeFile(path, old);
	const [loaded] = await AgentSession.load(root, runtime);
	expect(loaded?.session.thinking).toBe("off");
	expect(loaded?.snapshot().runs[0]?.events.at(-1)).toMatchObject({
		context: 0,
		usage: { cost: 0 },
	});
});
test("no raw provider error in history or client events", async () => {
	const { faux, events, session, port, path } = await setup();
	const privateMessage = randomUUID();
	faux.setResponses([
		fauxAssistantMessage("", {
			stopReason: "error",
			errorMessage: privateMessage,
		}),
	]);
	await session.prompt("请求", [], port);
	await session.waitForIdle();
	expect(events.at(-2)).toMatchObject({ code: "model_error" });
	expect(events.at(-1)).toMatchObject({ reason: "error" });
	expect(JSON.stringify(events) + (await readFile(path, "utf8"))).not.toContain(
		privateMessage,
	);
});

test("interrupted generation does not resume after restart", async () => {
	const { session, faux, port, path, root, runtime } = await setup();
	faux.setResponses([fauxAssistantMessage("结果")]);
	await session.prompt("问题", [], port);
	await session.waitForIdle();
	const lines = (await readFile(path, "utf8")).trim().split("\n");
	await writeFile(path, `${lines.slice(0, -1).join("\n")}\n`);
	const [loaded] = await AgentSession.load(root, runtime);
	expect(loaded?.session.running).toBe(false);
	expect(loaded?.snapshot().runs[0]?.events.at(-2)).toMatchObject({
		code: "interrupted",
	});
	expect(faux.state.callCount).toBe(1);
});

test("session writes and reads refuse symlinks", async () => {
	const { runtime, root, dir, path, session } = await setup();
	await rm(path);
	await symlink("/etc/passwd", path);
	await expect(AgentSession.load(root, runtime)).rejects.toMatchObject({
		code: "session_io",
	});
	await rm(dir, { recursive: true });
	const other = join(root, "other");
	await mkdir(other);
	await symlink(other, dir);
	await expect(
		AgentSession.create(root, session.session.model, runtime),
	).rejects.toMatchObject({ code: "session_io" });
});

test("pi rejects an out-of-project tool argument before reaching the port", async () => {
	const { session, port, faux, events } = await setup();
	let called = false;
	port.blocks = async () => {
		called = true;
		return [];
	};
	let hint = "";
	faux.setResponses([
		fauxAssistantMessage(
			fauxToolCall("read_blocks", { ids: [`../${"x".repeat(500)}`] }),
			{ stopReason: "toolUse" },
		),
		(context) => {
			const result = context.messages.at(-1);
			if (result?.role === "toolResult") hint = JSON.stringify(result.content);
			return fauxAssistantMessage("无法定位");
		},
	]);
	await session.prompt("读取测试", [], port);
	await session.waitForIdle();
	expect(called).toBe(false);
	expect(events).toContainEqual(
		expect.objectContaining({ type: "tool-end", isError: true }),
	);
	expect(hint).toContain("ids.0");
	expect(hint.length).toBeLessThanOrEqual(256);
});

test("old sessions remain readable without the configured provider", async () => {
	const { root, runtime, session, port } = await setup();
	const models = createModels();
	expect(await listModels(models)).toEqual([]);
	const [old] = await AgentSession.load(root, { ...runtime, models });
	expect(old?.session).toEqual(session.session);
	await expect(old?.prompt("继续", [], port)).rejects.toMatchObject({
		code: "model_unavailable",
	});
	expect(old?.session.running).toBe(false);
});

test("resume a failed tool turn with images both live and after restart", async () => {
	const { session, root, runtime, port, faux } = await setup();
	const jpeg = "/9j/QUJD";
	const id = await session.storeImage(jpeg);
	port.pdf = {
		page: 4,
		translated: true,
		view: async () => ({ items: [], data: "aW1hZ2U=" }),
	};
	faux.setResponses([
		fauxAssistantMessage(fauxToolCall("view_pdf_page", {}), {
			stopReason: "toolUse",
		}),
		fauxAssistantMessage("", { stopReason: "error" }),
	]);
	await session.prompt("看一下图", [], port, [], [{ id, thumbnail: jpeg }]);
	await session.waitForIdle();
	const [restored] = await AgentSession.load(root, runtime);
	if (!restored) throw Error("missing session");
	const requests: string[] = [];
	for (const s of [session, restored]) {
		faux.setResponses([
			({ messages }) => {
				requests.push(JSON.stringify(messages.slice(1, -1)));
				return fauxAssistantMessage("好的");
			},
		]);
		await s.prompt("继续", [], port);
		await s.waitForIdle();
	}
	expect(requests).toHaveLength(2);
	expect(requests[0]).toEqual(requests[1]);
	for (const part of [
		jpeg,
		"看一下图",
		"译稿第 4 页",
		"view_pdf_page",
		"aW1hZ2U=",
		"上一轮被中断",
	])
		expect(requests[0]).toContain(part);
});

test("request a progress report after twelve tool calls", async () => {
	const { session, port, faux } = await setup();
	let report = "";
	faux.setResponses([
		...Array.from({ length: 12 }, () =>
			fauxAssistantMessage(fauxToolCall("outline", {}), {
				stopReason: "toolUse",
			}),
		),
		({ messages }) => {
			report = JSON.stringify(messages.at(-1));
			return fauxAssistantMessage("是否继续？");
		},
	]);
	await session.prompt("找图", [], port);
	await session.waitForIdle();
	expect(report).toContain("汇报");
	expect(faux.state.callCount).toBe(13);
});

test("restart completes a dangling tool call without running it again", async () => {
	const { root, path, faux, runtime, session, port } = await setup();
	faux.setResponses([proposal(), fauxAssistantMessage("已处理")]);
	await session.prompt("改写这一句", [selection], port);
	await session.waitForIdle();
	const lines = (await readFile(path, "utf8")).trim().split("\n");
	const end = lines.findIndex((line) => line.includes('"role":"toolResult"'));
	expect(end).toBeGreaterThan(0);
	await writeFile(path, lines.slice(0, end).join("\n") + "\n");
	const [loaded] = await AgentSession.load(root, runtime);
	if (!loaded) throw Error("missing session");
	let result = "";
	faux.setResponses([
		({ messages }) => {
			result = JSON.stringify(messages);
			return fauxAssistantMessage("继续处理");
		},
	]);
	await loaded.prompt("继续", [], port);
	await loaded.waitForIdle();
	for (const part of ["改写这一句", "用户已停止", "上一轮被中断"])
		expect(result).toContain(part);
});
