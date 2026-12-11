import { z } from "zod";
/** Normalized path relative to the open project. */
export const filePath = z
	.string()
	.min(1)
	.refine(
		(s) =>
			!/[\\:\0]/.test(s) &&
			s.split("/").every((part) => part !== "" && !part.startsWith(".")),
	)
	.brand<"FilePath">();
export type FilePath = z.infer<typeof filePath>;
export const fileEntry = z.object({ path: filePath, editable: z.boolean() });
export type FileEntry = z.infer<typeof fileEntry>;
export const diagnostic = z.object({
	severity: z.enum(["error", "warning", "info"]),
	path: filePath,
	line: z.number().int().positive(),
	message: z.string(),
	raw: z.string(),
});
export type Diagnostic = z.infer<typeof diagnostic>;
export const frame = z.object({
	revision: z.number().int().nonnegative(),
	pages: z.array(
		z.object({
			index: z.number().int().positive(),
			width: z.number().positive(),
			height: z.number().positive(),
			hash: z.string().regex(/^[0-9a-f]{64}$/),
		}),
	),
	diagnostics: z.array(diagnostic),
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
	path: filePath,
	version,
	updates: z.array(update).min(1),
});
export const changed = push.extend({
	origin: z.enum(["user", "external", "agent", "translator", "history"]),
});
export type DocUpdates = z.infer<typeof changed>;
export const state = z.object({ text: z.string(), version });
export type DocState = z.infer<typeof state>;
