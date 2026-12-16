import type { AgentEvent as PiEvent } from "@earendil-works/pi-agent-core";
import type { Message, Usage as PiUsage } from "@earendil-works/pi-ai";
import { calculateContextTokens } from "@earendil-works/pi-ai/utils/estimate";
import { type AgentEvent, patchId, toolName, type Usage } from "@leaf/protocol";
import { z } from "zod";

export const details = z.object({
	summary: z.string().max(160),
	patchId: patchId.nullable().default(null),
});

function toolEnd(
	id: string,
	name: string,
	isError: boolean,
	data: unknown,
): AgentEvent[] {
	const tool = toolName.safeParse(name);
	if (!tool.success) return [];
	const info = details.safeParse(data).data;
	const events: AgentEvent[] = [
		{
			type: "tool-end",
			callId: id,
			name: tool.data,
			isError,
			summary: info?.summary ?? "调用失败",
		},
	];
	if (!isError && info?.patchId)
		events.push({ type: "patch", patchId: info.patchId });
	return events;
}

export function replay(message: Message): AgentEvent[] {
	const events: AgentEvent[] = [];
	if (message.role === "toolResult")
		return toolEnd(
			message.toolCallId,
			message.toolName,
			message.isError,
			message.details,
		);
	if (message.role === "assistant")
		for (const part of message.content) {
			if (part.type === "text") events.push({ type: "text", delta: part.text });
			if (part.type === "toolCall") {
				const name = toolName.safeParse(part.name);
				if (name.success)
					events.push({ type: "tool-start", callId: part.id, name: name.data });
			}
		}
	return events;
}

/** Translate pi events once. Assistant usage counts all requests including tool rounds. */
export class EventMapper {
	readonly usage: Usage = {
		requests: 0,
		input: 0,
		output: 0,
		cacheRead: 0,
		cacheWrite: 0,
		reasoning: 0,
		cost: 0,
	};
	context = 0;
	unauthorized = false;
	reason: Extract<AgentEvent, { type: "end" }>["reason"] = "completed";
	add(usage: PiUsage) {
		this.usage.requests++;
		this.usage.cost += usage.cost.total;
		this.usage.reasoning += usage.reasoning ?? 0;
		for (const k of ["input", "output", "cacheRead", "cacheWrite"] as const)
			this.usage[k] += usage[k];
	}
	end(reason = this.reason): AgentEvent {
		return { type: "end", reason, usage: this.usage, context: this.context };
	}
	map(event: PiEvent): AgentEvent[] {
		switch (event.type) {
			case "message_update": {
				const e = event.assistantMessageEvent;
				return e.type === "text_delta"
					? [{ type: "text", delta: e.delta }]
					: [];
			}
			case "tool_execution_start": {
				const name = toolName.safeParse(event.toolName);
				return name.success
					? [{ type: "tool-start", name: name.data, callId: event.toolCallId }]
					: [];
			}
			case "tool_execution_end":
				return toolEnd(
					event.toolCallId,
					event.toolName,
					event.isError,
					z.object({ details: z.unknown() }).safeParse(event.result).data
						?.details,
				);
			case "message_end":
				if (event.message.role === "assistant") {
					const { usage, stopReason } = event.message;
					this.add(usage);
					this.context = calculateContextTokens(usage);
					if (stopReason === "error" || stopReason === "length")
						this.reason = "error";
					if (stopReason === "aborted") this.reason = "aborted";
				}
		}
		return [];
	}
	async handle(
		event: PiEvent,
		emit: (event: AgentEvent) => void,
		save: (m: Message) => Promise<void>,
	) {
		for (const translated of this.map(event)) emit(translated);
		if (event.type === "message_end" && event.message.role !== "system")
			await save(event.message);
	}
}
