import { z } from "zod";
/** Normalized path relative to the open project. */
export const filePath = z
	.string()
	.min(1)
	.refine(
		(s) =>
			!/[\\:\0]/.test(s) &&
			s
				.split("/")
				.every(
					(part) =>
						part !== "" &&
						part !== "node_modules" &&
						!part.startsWith(".") &&
						!/\p{Cc}/u.test(part),
				),
	)
	.brand<"FilePath">();
export type FilePath = z.infer<typeof filePath>;
export const texPath = filePath.refine((path) => /\.tex$/i.test(path));
export const shadowPath = z
	.string()
	.startsWith(".leaf/zh/")
	.refine((p) => texPath.safeParse(p.slice(9)).success)
	.brand<"FilePath">()
	.brand<"ShadowPath">();
export const documentPath = z.union([filePath, shadowPath]);
export type ShadowPath = z.infer<typeof shadowPath>;
export const fileEntry = z.object({
	path: filePath,
	editable: z.boolean(),
	directory: z.literal(true).optional(),
	preview: z.enum(["image", "pdf"]).optional(),
});
export const upload = z.object({
	path: filePath,
	snippet: z.string().nullable(),
});
export type FileEntry = z.infer<typeof fileEntry>;
export const diagnostic = z.object({
	severity: z.enum(["error", "warning", "info"]),
	path: filePath,
	line: z.number().int().positive(),
	message: z.string(),
	raw: z.string(),
});
export type Diagnostic = z.infer<typeof diagnostic>;
export const previewPage = z.object({
	index: z.number().int().positive(),
	width: z.number().positive(),
	height: z.number().positive(),
	hash: z.string().regex(/^[0-9a-f]{32}$/),
});
export type PreviewPage = z.infer<typeof previewPage>;
export const rawFrame = z.object({
	revision: z.number().int().nonnegative(),
	pages: z.array(previewPage),
	diagnostics: z.array(diagnostic),
});
export const frame = rawFrame.extend({
	missingResource: z.boolean().optional(),
	position: z
		.object({ page: z.number().int().positive(), offset: z.number() })
		.optional(),
	syncState: z.enum(["pending", "ready", "unavailable"]).default("pending"),
	seq: z.number().int().nonnegative(),
	stage: z.enum(["live", "converged"]),
	timings: z.object({
		queueMs: z.number().nonnegative(),
		engineMs: z.number().nonnegative(),
		totalMs: z.number().nonnegative(),
		rasterMs: z.number().nonnegative().optional(),
	}),
});
export type PreviewFrame = z.infer<typeof frame>;
export const version = z.number().int().nonnegative();
const section = z.union([version, z.tuple([version]).rest(z.string())]);
export const update = z.object({
	clientID: z.string(),
	changes: z.array(section),
});
export type Update = z.infer<typeof update>;
export const push = z.object({
	path: documentPath,
	version,
	updates: z.array(update).min(1),
	visiblePage: z.number().int().positive().optional(),
});
export const changed = push.extend({
	origin: z.enum(["user", "external", "agent", "translator", "history"]),
});
export type DocUpdates = z.infer<typeof changed>;
export const state = z.object({ text: z.string(), version });
export type DocState = z.infer<typeof state>;
