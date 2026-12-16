import type { Message, ToolCall } from "@earendil-works/pi-ai";
import type { Question } from "@leaf/protocol";

export function questionImages(question: Question) {
	return (
		question.images?.map(({ id }) => ({
			type: "image" as const,
			mimeType: "image/jpeg",
			data: id,
		})) ?? []
	);
}

/** Complete a partial tool batch before presenting the next question to a provider. */
export function turnHistory(
	question: Question,
	messages: Message[],
	completed: boolean,
): Message[] {
	if (completed) return messages;
	const result: Message[] = [];
	const pending = new Map<string, ToolCall>();
	const timestamp = messages.at(-1)?.timestamp ?? 0;
	if (messages[0]?.role !== "user")
		result.push({
			role: "user",
			timestamp,
			content: [
				{ type: "text", text: question.text },
				...questionImages(question),
			],
		});
	for (const m of messages) {
		if (m.role === "assistant") {
			if (!m.content.length) continue;
			for (const c of m.content)
				if (c.type === "toolCall") pending.set(c.id, c);
			result.push({ ...m, stopReason: pending.size ? "toolUse" : "stop" });
		} else {
			if (m.role === "toolResult") pending.delete(m.toolCallId);
			result.push(m);
		}
	}
	for (const call of pending.values())
		result.push({
			role: "toolResult",
			timestamp,
			toolName: call.name,
			toolCallId: call.id,
			isError: true,
			content: [{ type: "text", text: "用户已停止" }],
		});
	result.push({
		role: "user",
		timestamp,
		content: "[上一轮被中断，收到继续请求时从已完成的步骤接着做。]",
	});
	return result;
}
