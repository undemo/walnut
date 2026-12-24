import { z } from "zod";
import { patchView, runId, structure } from "./agent.ts";
import { shadowPath, texPath, version } from "./domain.ts";
import { blockId, blockKind, range } from "./location.ts";

export const direction = z.enum(["en-to-zh", "zh-to-en"]);
export const term = z.strictObject({
	zh: z.string().trim().min(1),
	en: z.string().trim().min(1),
	note: z.string().optional(),
});
export const glossary = z.strictObject({ version, entries: z.array(term) });
export const initialization = z.discriminatedUnion("direction", [
	z.strictObject({ direction: z.literal("auto") }),
	z.strictObject({ direction: z.literal("en-to-zh") }),
	z.strictObject({
		direction: z.literal("zh-to-en"),
		drafts: z
			.array(z.strictObject({ path: texPath, text: z.string().min(1) }))
			.min(1)
			.optional(),
	}),
]);
export const progress = z.object({
	runId,
	direction,
	state: z.enum(["running", "completed", "cancelled"]),
	total: version,
	accepted: version,
	failed: version,
	skipped: version,
});
const side = z.object({ id: blockId, range });
const entry = z
	.object({
		zh: side.optional(),
		en: side.optional(),
		kind: blockKind,
		pinned: z.boolean(),
		direction: direction.optional(),
		changes: z
			.object({
				en: z.object({ before: z.string(), after: z.string() }),
				zh: z.object({ before: z.string(), after: z.string() }),
			})
			.optional(),
		status: z.enum(["synced", "pending", "zh-stale", "conflict", "pinned"]),
		mode: z.enum(["translate", "copy", "unpaired"]),
		structure: structure.optional(),
		activity: z.enum(["idle", "queued", "translating", "review", "failed"]),
		detail: z.string().optional(),
		error: z
			.enum([
				"model_unavailable",
				"model_error",
				"invalid_translation",
				"block_too_large",
				"invalid_structure",
				"version_conflict",
				"history_disabled",
				"history_unavailable",
				"snapshot_failed",
				"bilingual_io",
			])
			.optional(),
		proposal: patchView.optional(),
	})
	.refine((e) => !!(e.zh || e.en));
export const bilingualStatus = z.object({
	path: texPath,
	seq: version,
	available: z.boolean(),
	unfinished: z.boolean(),
	requests: version,
	pairedPath: texPath.optional(),
	direction: direction.optional(),
	enVersion: version,
	shadow: z.object({ path: shadowPath, version }).optional(),
	entries: z.array(entry),
	progress: progress.optional(),
});
export const bySide = z.union([
	z.strictObject({ zhBlockId: blockId }),
	z.strictObject({ enBlockId: blockId }),
]);
export type Term = z.infer<typeof term>;
export type Direction = z.infer<typeof direction>;
export type AlignmentEntry = z.infer<typeof entry>;
