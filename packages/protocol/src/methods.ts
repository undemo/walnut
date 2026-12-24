import { z } from "zod";
import {
	agentEvent,
	chatImageLimit,
	fileAnchor,
	instructions,
	modelConfig,
	modelList,
	patchId,
	patchStatus,
	patchView,
	question,
	quota,
	run,
	runId,
	session,
	sessionId,
} from "./agent.ts";
import {
	bilingualStatus,
	bySide,
	glossary,
	initialization,
	progress,
} from "./bilingual.ts";
import {
	changed,
	fileEntry,
	filePath,
	frame,
	push,
	state,
	version,
} from "./domain.ts";
import {
	historyEntry,
	historyId,
	historyMethods,
	type incomplete,
	repository,
} from "./history.ts";
import {
	anchor,
	block,
	blockId,
	doc,
	hit,
	located,
	page,
	range,
	rect,
	resolution,
	selection,
	snapshotPath,
	view,
} from "./location.ts";
import { texDecision, texState } from "./tex.ts";
/** Tie wire schemas to the literal RPC name. */
export function method<P extends z.ZodType, R extends z.ZodType>(
	params: P,
	result: R,
) {
	return { params, result };
}
const documentPath = push.pick({ path: true });
const move = z.strictObject({ from: filePath, to: filePath });
const empty = z.strictObject({});
const bySession = z.strictObject({ sessionId });
const byPatch = z.strictObject({ id: patchId });
const review = z.discriminatedUnion("outcome", [
	z.object({ item: patchView, outcome: z.literal("conflicted") }),
	z.object({
		item: patchView,
		outcome: z.literal("accepted"),
		snapshotId: historyId,
	}),
	z.object({
		item: patchView,
		outcome: z.literal("snapshot_failed"),
		snapshotError: z.string(),
	}),
]);
const sessionInfo = z.object({ session });
export const methods = {
	...historyMethods,
	"tex.current": method(empty, texState),
	"tex.decide": method(texDecision, z.object({ applied: z.boolean() })),
	"bilingual.configure": method(
		z.strictObject({ retries: z.int().min(0).max(5) }),
		empty,
	),
	"bilingual.init": method(initialization, progress),
	"bilingual.cancel": method(z.strictObject({ runId }), empty),
	"bilingual.status": method(
		bilingualStatus
			.pick({ path: true })
			.extend({ resume: z.boolean().optional() })
			.strict(),
		bilingualStatus,
	),
	"bilingual.resolve": method(
		z.strictObject({
			id: blockId,
			enVersion: version,
			zhVersion: version,
			choice: z.enum(["en", "zh", "both", "rebuild"]),
		}),
		empty,
	),
	"bilingual.retranslate": method(bySide, empty),
	"bilingual.pin": method(
		z.strictObject({ enBlockId: blockId, pinned: z.boolean() }),
		empty,
	),
	"bilingual.glossary.get": method(empty, glossary),
	"bilingual.glossary.set": method(glossary, glossary),
	"agent.listModels": method(empty, modelList),
	"agent.listSessions": method(empty, z.object({ sessions: z.array(session) })),
	"agent.createSession": method(
		z.strictObject({ ...modelConfig, instructions }),
		sessionInfo,
	),
	"agent.quota": method(
		z.strictObject({ provider: z.string().min(1) }),
		z.object({ quota: quota.nullable() }),
	),
	"agent.configure": method(bySession.extend(modelConfig), sessionInfo),
	"agent.getSession": method(
		bySession,
		sessionInfo.extend({ seq: version, runs: z.array(run) }),
	),
	"agent.locateBlock": method(
		z.object({ id: blockId }),
		doc.extend({ range }).nullable(),
	),
	"agent.selection": method(
		doc.extend({ path: push.shape.path, range }),
		z.object({ anchors: question.shape.anchors }),
	),
	"agent.storeImage": method(
		bySession.extend({
			data: z.string().max(chatImageLimit.base64).startsWith("/9j/").base64(),
		}),
		z.object({ id: z.uuid() }),
	),
	"agent.getImage": method(
		bySession.extend({ id: z.uuid() }),
		z.object({ data: z.string() }),
	),
	"agent.prompt": method(
		bySession.extend({
			text: question.shape.text,
			images: question.shape.images,
			page: z.int().positive().optional(),
			anchors: z.array(question.shape.anchors.element),
			files: z.array(fileAnchor).optional(),
		}),
		z.object({ runId }),
	),
	"agent.abort": method(bySession.extend({ runId }), empty),
	"patch.list": method(
		bySession.extend({
			status: patchStatus.optional(),
		}),
		z.object({ items: z.array(patchView) }),
	),
	"patch.accept": method(byPatch, review),
	"patch.reject": method(byPatch, z.object({ item: patchView })),
	"patch.acceptAll": method(
		bySession.extend({
			ids: z
				.array(patchId)
				.min(1)
				.refine((ids) => new Set(ids).size === ids.length),
		}),
		z.object({ results: z.array(review) }),
	),
	"doc.blocks": method(
		doc,
		z.object({ version: doc.shape.version, blocks: z.array(block) }),
	),
	"sync.forward": method(
		view.extend({ ...doc.shape, range }),
		view.extend({ hits: z.array(hit) }),
	),
	"sync.backward": method(
		page.extend({ x: z.number().nonnegative(), y: z.number().nonnegative() }),
		view.extend({
			target: located.extend({ line: z.number().int().positive() }).nullable(),
		}),
	),
	"sync.resolveSelection": method(
		page.extend({ rect }),
		view.extend({
			items: z.array(selection),
			snapshotUrl: snapshotPath.optional(),
		}),
	),
	"sync.resolveAnchor": method(z.object({ anchor }), resolution),
	"project.outline": method(
		empty,
		z.object({
			items: z.array(
				doc.extend({
					id: blockId,
					range,
					line: z.number().int().positive(),
					level: version,
					parentId: blockId.optional(),
					title: z.string(),
					zhTitle: z.string().optional(),
					pending: z.boolean(),
				}),
			),
			labels: z.array(
				z.object({ key: z.string(), path: filePath, source: z.string() }),
			),
		}),
	),
	"project.open": method(
		z.object({ root: z.string() }),
		z.object({ mainFile: filePath, files: z.array(fileEntry), repository }),
	),
	"fs.create": method(
		z.strictObject({ path: filePath, kind: z.enum(["directory", "file"]) }),
		empty,
	),
	"fs.rename": method(move, empty),
	"fs.delete": method(
		z.strictObject({ path: filePath }),
		z.object({ before: historyId.nullable() }),
	),
	"fs.list": method(empty, z.array(fileEntry)),
	"doc.open": method(documentPath, state),
	"doc.save": method(documentPath, empty),
	"doc.push": method(push, z.object({ accepted: z.boolean() })),
	"preview.select": method(
		z.object({ translated: z.boolean() }),
		frame.nullable(),
	),
	"preview.position": method(
		z.object({ page: z.number().int().positive(), offset: z.number() }),
		empty,
	),
	"preview.current": method(empty, frame.nullable()),
	"preview.setEngine": method(
		z.object({ engine: z.enum(["live", "full"]) }),
		empty,
	),
	"preview.setScale": method(
		z.object({ scale: z.union([z.literal(1), z.literal(2), z.literal(3)]) }),
		empty,
	),
};
export const errorCode = z.enum([
	"path_outside_project",
	"file_unavailable",
	"file_exists",
	"type_mismatch",
	"asset_too_large",
	"conversion_failed",
	"invalid_move",
	"main_protected",
	"version_conflict",
	"sync_pending",
	"sync_unavailable",
	"invalid_params",
	"method_not_found",
	"internal_error",
	"history_disabled",
	"history_unavailable",
	"history_busy",
	"history_not_found",
	"history_too_large",
	"history_incomplete",
	"history_unchanged",
	"history_undo_expired",
	"anchor_lost",
	"session_io",
	"session_busy",
	"model_unavailable",
	"selection_too_large",
	"selection_unpaired",
	"selection_conflict",
	"selection_copy",
	"session_not_found",
	"patch_not_found",
	"patch_closed",
	"init_busy",
	"init_conflict",
	"invalid_glossary",
	"invalid_structure",
	"block_too_large",
	"bilingual_io",
]);
export const notifications = {
	"bilingual.changed": bilingualStatus,
	"bilingual.progress": progress,
	"bilingual.glossary.changed": glossary,
	"agent.sessionChanged": sessionInfo,
	"agent.event": bySession.extend({ runId, seq: version, event: agentEvent }),
	"patch.changed": z.object({ item: patchView }),
	"history.changed": z.union([
		z.object({ entry: historyEntry }),
		z.object({ restored: z.literal(true) }),
		z.object({ repository }),
		z.object({ error: z.object({ code: errorCode, message: z.string() }) }),
	]),
	"doc.updates": changed,
	"preview.started": z.object({ translated: z.boolean(), revision: version }),
	"preview.frame": frame,
	"preview.translation": frame,
	"tex.changed": texState,
	"fs.changed": z.object({
		added: z.array(filePath),
		removed: z.array(filePath),
		modified: z.array(filePath),
		moved: z.array(move).optional(),
	}),
};
export type Method = keyof typeof methods;
export type Params<K extends Method> = z.output<(typeof methods)[K]["params"]>;
export type Result<K extends Method> = z.output<(typeof methods)[K]["result"]>;
export type Notice = keyof typeof notifications;
export type Payload<K extends Notice> = z.output<(typeof notifications)[K]>;
export type Handlers = {
	[K in Method]: (params: Params<K>) => Result<K> | Promise<Result<K>>;
};
/** Bind an exhaustive handler table and validate requests before dispatch. */
export function defineHandlers(handlers: Handlers) {
	return async <K extends Method>(name: K, input: unknown) => {
		const params = methods[name].params.parse(input) as Params<K>;
		return methods[name].result.parse(await handlers[name](params));
	};
}
export class LeafError extends Error {
	readonly recovery: z.infer<typeof incomplete> | undefined;
	readonly code: z.infer<typeof errorCode>;
	constructor(
		code: z.infer<typeof errorCode>,
		message: string,
		recovery?: z.infer<typeof incomplete>,
	) {
		super(message);
		this.code = code;
		this.recovery = recovery;
	}
}
