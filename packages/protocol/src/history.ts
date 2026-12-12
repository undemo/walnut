import { z } from "zod";
import { documentPath, filePath, version } from "./domain.ts";
import { block, blockId } from "./location.ts";

const objectId = z.string().regex(/^[0-9a-f]{40}$/);
export const historyId = objectId.brand<"HistoryId">();
export const historyPath = z.union([
	filePath,
	z.literal(".gitignore"),
	z
		.string()
		.startsWith(".leaf/")
		.refine(
			(p) =>
				!p.startsWith(".leaf/cache/") &&
				!/^\.leaf\/sessions(?:\/|$)/.test(p) &&
				filePath.safeParse(p.slice(6)).success,
		),
]);
export const repository = z.object({
	state: z.enum(["ready", "missing", "unavailable"]),
	needsIgnore: z.boolean(),
	oversized: z.array(historyPath),
});
export type Repository = z.infer<typeof repository>;
const summary = z.object({
	added: version,
	deleted: version,
	modified: version,
});
const base = z.object({
	id: historyId,
	time: z.number().int(),
	files: summary,
});
export const historyEntry = z.discriminatedUnion("kind", [
	base.extend({
		kind: z.literal("snapshot"),
		source: z.enum(["idle", "agent", "translator"]),
		head: historyId.nullable(),
		parent: historyId.nullable(),
	}),
	base.extend({
		kind: z.literal("milestone"),
		source: z.enum(["user", "external"]),
		name: z.string(),
	}),
]);
export type HistoryEntry = z.infer<typeof historyEntry>;
const fileScope = z.strictObject({ path: historyPath });
const blockScope = z.strictObject({ path: documentPath, blockId });
const scope = z.union([z.literal("project"), blockScope, fileScope]);
const restore = z.strictObject({
	entry: historyId,
	scope,
	currentTree: objectId,
});
export type RestoreRequest = z.infer<typeof restore>;
const undo = z.uuid();
const side = z.object({ block, text: z.string() }).nullable();
const change = summary.keyof();
const blockDiff = z.object({
	change,
	before: side,
	after: side,
	moved: z.boolean(),
	restore: blockScope.nullable(),
});
const fileDiff = z.object({
	path: historyPath,
	change,
	binary: z.boolean(),
	blocks: z.array(blockDiff),
	restore: fileScope.nullable(),
});
const revision = z.union([historyId, z.literal("current")]);
const filter = z.strictObject({ path: historyPath.optional() });
export const historyMethods = {
	"history.init": { params: z.strictObject({}), result: repository },
	"history.list": {
		params: filter.extend({
			limit: z.number().int().min(1).max(100).optional(),
			cursor: z.string().optional(),
		}),
		result: z.object({
			entries: z.array(historyEntry),
			next: z.string().nullable(),
		}),
	},
	"history.diff": {
		params: filter.extend({ from: revision, to: revision }),
		result: z.object({
			files: z.array(fileDiff),
			currentTree: objectId.nullable(),
		}),
	},
	"history.createMilestone": {
		params: z.strictObject({
			name: z
				.string()
				.trim()
				.min(1)
				.regex(/^[^\r\n\0]+$/),
		}),
		result: historyEntry,
	},
	"history.restore": {
		params: z.union([restore, z.strictObject({ undo })]),
		result: z.object({ undo: undo.nullable(), files: summary }),
	},
};
export const incomplete = z.object({
	before: historyId.nullable(),
	written: z.array(historyPath),
});
