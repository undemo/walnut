import { z } from "zod";
import { documentPath, filePath, previewPage, version } from "./domain.ts";
export const range = z
	.object({ from: version, to: version })
	.refine((r) => r.from <= r.to);
export type TextRange = z.infer<typeof range>;
export const rect = z.object({
	x: z.number().nonnegative(),
	y: z.number().nonnegative(),
	width: z.number().positive(),
	height: z.number().positive(),
});
export type Rect = z.infer<typeof rect>;
export const blockId = z
	.string()
	.regex(/^b_[0-7][0-9A-HJKMNP-TV-Z]{25}$/)
	.brand<"BlockId">();
export type BlockId = z.infer<typeof blockId>;
export const blockKind = z.enum([
	"heading",
	"paragraph",
	"caption",
	"equation",
	"list-item",
	"environment",
]);
export type BlockKind = z.infer<typeof blockKind>;
export const block = z.object({
	id: blockId,
	path: documentPath,
	kind: blockKind,
	range,
	hash: z.string(),
	parent: blockId.optional(),
});
export type Block = z.infer<typeof block>;
const context = z
	.string()
	.max(64)
	.refine((v) => Array.from(v).length <= 32);
export const anchor = z.object({
	path: filePath,
	blockId,
	quote: z.string(),
	prefix: context,
	suffix: context,
});
export type Anchor = z.infer<typeof anchor>;
export const view = z.object({ revision: version, seq: version });
export const page = view.extend({
	page: z.number().int().positive(),
	hash: previewPage.shape.hash,
});
export const doc = z.object({ path: filePath, version });
export const sourceLocation = z.object({
	path: filePath,
	range,
	lineRange: z.object({
		from: z.number().int().positive(),
		to: z.number().int().positive(),
	}),
});
export const located = sourceLocation.extend({ version });
export const selection = located.extend({
	anchor,
	confidence: z.number().min(0).max(1),
});
export const hit = z.object({
	page: z.number().int().positive(),
	hash: previewPage.shape.hash,
	rect,
});
export const resolution = z.discriminatedUnion("status", [
	located.extend({ status: z.literal("resolved") }),
	z.object({ status: z.literal("lost") }),
]);
export const snapshotPath = z.string().regex(/^\/snapshots\/[a-f0-9-]+\.png$/);
export type Selection = z.infer<typeof selection>;
export type View = z.infer<typeof view>;
