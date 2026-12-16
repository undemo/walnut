import { z } from "zod";
import { documentPath, filePath, version } from "./domain.ts";
import { anchor, range } from "./location.ts";

export const sessionId = z.uuid().brand<"SessionId">();
export const patchId = z.uuid().brand<"PatchId">();
export const runId = z.uuid().brand<"RunId">();
export const modelRef = z.object({
	provider: z.string().min(1),
	id: z.string().min(1),
});
export const instructions = z.string().trim().max(4096).optional();
export const modelThinkingLevel = z.enum([
	"off",
	"minimal",
	"low",
	"medium",
	"high",
	"xhigh",
	"max",
]);
export type ModelThinkingLevel = z.infer<typeof modelThinkingLevel>;
export const modelList = z.object({
	models: modelRef
		.extend({
			name: z.string(),
			account: z.string(),
			thinking: modelThinkingLevel.array(),
			contextWindow: z.number(),
			image: z.boolean(),
		})
		.array(),
});
export const modelConfig = { model: modelRef, thinking: modelThinkingLevel };
export const session = z.object({
	id: sessionId,
	...modelConfig,
	createdAt: version,
	running: z.boolean(),
});
export const selectionLimit = { count: 8, length: 4096 } as const;
const agentAnchor = anchor.extend({
	zh: anchor.omit({ path: true }).optional(),
});
export type AgentAnchor = z.infer<typeof agentAnchor>;
export const fileAnchor = z.strictObject({
	kind: z.literal("file"),
	path: filePath,
});
export const chatImageLimit = { count: 8, base64: 3300000 } as const;
export const chatImage = z.object({
	id: z.uuid(),
	thumbnail: z.string().max(48000).startsWith("/9j/").base64(),
});
export const question = z.object({
	text: z.string().trim().min(1).max(4096),
	images: z.array(chatImage).max(chatImageLimit.count).optional(),
	pdf: z
		.object({ page: z.int().positive(), translated: z.boolean() })
		.optional(),
	anchors: z.array(agentAnchor).max(selectionLimit.count),
	files: z.array(fileAnchor).max(selectionLimit.count).optional(),
});
export const toolName = z.enum([
	"outline",
	"read_blocks",
	"search",
	"propose_edit",
	"compile_status",
	"list_dir",
	"read_file",
	"image_info",
	"view_image",
	"view_pdf_page",
]);
const usage = z.object({
	requests: version,
	input: version,
	output: version,
	cacheRead: version,
	cacheWrite: version,
	reasoning: version.default(0),
	cost: z.number().default(0),
});
export const agentEvent = z.discriminatedUnion("type", [
	z.object({ type: z.literal("start"), question }),
	z.object({ type: z.literal("text"), delta: z.string() }),
	z.object({
		type: z.literal("tool-start"),
		callId: z.string(),
		name: toolName,
	}),
	z.object({
		type: z.literal("tool-end"),
		callId: z.string(),
		name: toolName,
		isError: z.boolean(),
		summary: z.string().max(160),
	}),
	z.object({ type: z.literal("patch"), patchId }),
	z.object({
		type: z.literal("error"),
		code: z.enum(["model_error", "session_io", "interrupted"]),
		message: z.string(),
	}),
	z.object({
		type: z.literal("end"),
		reason: z.enum(["completed", "aborted", "error"]),
		usage,
		context: version.default(0),
	}),
]);
export const run = z.object({ runId, events: z.array(agentEvent) });
export const quota = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("plan"),
		windows: z.array(
			z.object({
				minutes: z.number(),
				usedPercent: z.number(),
				resetsAt: z.number(),
			}),
		),
	}),
	z.object({
		kind: z.literal("balance"),
		remaining: z.number().nullable(),
		used: z.number(),
	}),
]);
export type Quota = z.infer<typeof quota>;
export const patchStatus = z.enum([
	"proposed",
	"accepted",
	"rejected",
	"conflicted",
]);
export const structure = z.enum(["insert", "delete", "split", "merge"]);
export const patch = z
	.object({
		id: patchId,
		createdAt: version,
		rationale: z.string().max(160).optional(),
	})
	.and(
		z.discriminatedUnion("origin", [
			z.object({
				origin: z.literal("agent"),
				sessionId,
				zh: z
					.object({
						blockId: anchor.shape.blockId,
						before: z.string().max(4096),
						after: z.string().max(4096),
						enHash: z.string(),
					})
					.optional(),
				anchor,
				before: z.string().min(1).max(4096),
				after: z.string().max(4096),
			}),
			z.object({
				origin: z.literal("translator"),
				sessionId: z.never().optional(),
				anchor: anchor.extend({ path: documentPath }),
				before: z.string(),
				after: z.string(),
				structure: structure.optional(),
			}),
		]),
	)
	.and(
		z.discriminatedUnion("status", [
			z.object({ status: patchStatus.exclude(["conflicted"]) }),
			z.object({
				status: z.literal("conflicted"),
				reason: z.enum(["anchor_lost", "text_changed", "overlap"]),
			}),
		]),
	);
const position = z.object({ version, range });
export const patchView = z.object({
	patch,
	location: position.optional(),
	zhLocation: position.optional(),
});
export type AgentEvent = z.infer<typeof agentEvent>;
export type Question = z.infer<typeof question>;
export type Session = z.infer<typeof session>;
export type Run = z.infer<typeof run>;
export type Patch = z.infer<typeof patch>;
export type PatchView = z.infer<typeof patchView>;
export type Usage = z.infer<typeof usage>;
export type ToolName = z.infer<typeof toolName>;

/** Coalesce adjacent text chunks in both live and restored transcripts. */
export function appendEvent(
	events: AgentEvent[],
	event: AgentEvent,
): AgentEvent[] {
	const last = events.at(-1);
	if (event.type === "text" && last?.type === "text")
		return [
			...events.slice(0, -1),
			{ type: "text", delta: last.delta + event.delta },
		];
	return [...events, event];
}
