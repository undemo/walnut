import { randomUUID } from "node:crypto";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { patchId } from "@leaf/protocol";
import { expect, test } from "vitest";
import { EventMapper } from "./events.ts";

test("map visible text and omit reasoning", () => {
	const mapper = new EventMapper();
	const message = fauxAssistantMessage("结果");
	const base = { type: "message_update" as const, message };
	const partial = message;
	expect(
		mapper.map({
			...base,
			assistantMessageEvent: {
				type: "text_delta",
				partial,
				delta: "结果",
				contentIndex: 0,
			},
		}),
	).toEqual([{ type: "text", delta: "结果" }]);
	expect(
		mapper.map({
			...base,
			assistantMessageEvent: {
				type: "thinking_delta",
				partial,
				delta: "隐藏",
				contentIndex: 1,
			},
		}),
	).toEqual([]);
});
test("only successful tool execution emits a patch", () => {
	const mapper = new EventMapper();
	const id = patchId.parse(randomUUID());
	const tool = { toolName: "propose_edit", toolCallId: "t" };
	const result = { details: { summary: "提交", patchId: id } };
	expect(
		mapper.map({ ...tool, type: "tool_execution_start", args: {} }),
	).toEqual([{ type: "tool-start", callId: "t", name: "propose_edit" }]);
	const end = { ...tool, type: "tool_execution_end" as const, result };
	expect(mapper.map({ ...end, isError: false }).at(-1)).toEqual({
		type: "patch",
		patchId: id,
	});
	expect(mapper.map({ ...end, isError: true })).toHaveLength(1);
});
test("sum usage across requests and report abort", () => {
	const mapper = new EventMapper();
	const message = fauxAssistantMessage("结果");
	message.usage = {
		...message.usage,
		input: 12,
		output: 8,
		cacheRead: 7,
		cacheWrite: 4,
		cost: { ...message.usage.cost, total: 0.25 },
	};
	mapper.map({ type: "message_end", message });
	mapper.map({
		type: "message_end",
		message: {
			...message,
			usage: { ...message.usage, totalTokens: 42 },
			stopReason: "aborted",
		},
	});
	expect(mapper.usage).toEqual({
		requests: 2,
		input: 24,
		output: 16,
		cacheRead: 14,
		cacheWrite: 8,
		reasoning: 0,
		cost: 0.5,
	});
	expect(mapper.context).toBe(42);
	expect(mapper.reason).toBe("aborted");
});
