import type { AgentTool } from "@earendil-works/pi-agent-core";
import type { ImageContent, TextContent } from "@earendil-works/pi-ai";
import {
	blockId,
	filePath,
	LeafError,
	type ToolName,
	version,
} from "@leaf/protocol";
import type { SelectionTarget, WorkspacePort } from "@leaf/workspace-port";
import { z } from "zod";
import {
	diagnostics,
	fileChunk,
	outline,
	page,
	ReadSet,
	search,
	ToolHint,
} from "./queries.ts";

const offset = version.optional();
const edit = z.strictObject({
	selection: z.int().min(1).max(8).optional(),
	blockId: blockId.optional(),
	quote: z.string().min(1).max(4096).optional(),
	after: z.string().max(4096),
	zh: z.string().max(4096).optional(),
	rationale: z.string().max(160).optional(),
});

function hint(error: unknown) {
	if (error instanceof ToolHint) return error.message;
	if (error instanceof LeafError) {
		if (
			[
				"sync_pending",
				"sync_unavailable",
				"invalid_params",
				"invalid_structure",
			].includes(error.code)
		)
			return error.message.slice(0, 160);
		if (error.code === "anchor_lost" || error.code === "version_conflict")
			return "原文已变化，请重新 read_blocks 定位目标。";
		if (error.code === "file_unavailable")
			return "文件不可用或类型不符，请用 list_dir 重新查询。";
		if (
			[
				"asset_too_large",
				"conversion_failed",
				"type_mismatch",
				"path_outside_project",
			].includes(error.code)
		)
			return error.message.slice(0, 160);
	}
	return "工具内部错误，请稍后重试。";
}

function argumentsFor<T extends z.ZodObject>(schema: T, input: unknown) {
	const parsed = schema.safeParse(input);
	if (parsed.success) return parsed.data;
	const issue = parsed.error.issues[0];
	const field =
		issue?.code === "unrecognized_keys"
			? issue.keys.join(",")
			: issue?.path.join(".");
	throw new ToolHint(
		`参数 ${field || "根对象"} 无效（${issue?.code}），请按工具声明修正。`.slice(
			0,
			160,
		),
	);
}

function tool<T extends z.ZodObject, D extends object>(
	name: ToolName,
	description: string,
	schema: T,
	run: (params: z.output<T>, signal?: AbortSignal) => Promise<D> | D,
	content: (data: D) => (TextContent | ImageContent)[] = (data) => [
		{ type: "text", text: JSON.stringify(data) },
	],
): AgentTool {
	const { $schema: _schema, ...parameters } = z.toJSONSchema(schema);
	return {
		name,
		label: name,
		description,
		parameters,
		prepareArguments: (input) => argumentsFor(schema, input),
		async execute(_id, input, signal) {
			try {
				signal?.throwIfAborted();
				const data = await run(argumentsFor(schema, input), signal);
				const summary =
					"items" in data && Array.isArray(data.items)
						? `返回 ${data.items.length} 项`
						: "已完成";
				return {
					content: content(data),
					details: { summary, ...("patchId" in data ? data : {}) },
				};
			} catch (error) {
				signal?.throwIfAborted();
				const summary = hint(error);
				return {
					content: [{ type: "text", text: summary }],
					details: { summary },
					isError: true,
				};
			}
		},
	};
}

function proposeTool(
	port: WorkspacePort,
	selections: SelectionTarget[],
	read: ReadSet,
) {
	return tool(
		"propose_edit",
		"改本轮选区用 selection 编号和 after，不传 blockId、quote。非选区先 read_blocks，再用 blockId 和 after，局部加唯一 quote。配对块只改排版（宽度、浮动参数等）可省略 zh，自动同步。改正文须另传完整中文块 zh，环境含图注等子块，插段需两侧保留原段并空行追加。",
		edit,
		async ({ selection, blockId, quote, after, zh, rationale }, signal) => {
			const target =
				selection && !blockId && !quote
					? selections[selection - 1]
					: !selection && blockId
						? read.target(blockId, quote)
						: undefined;
			if (!target)
				throw new ToolHint(
					"改选区仅用有效 selection 编号，去掉 blockId 和 quote。非选区先 read_blocks。",
				);
			const before =
				"anchor" in target
					? target.before
					: (target.quote ?? target.block.text);
			if (before.length > 4096)
				throw new ToolHint("原文超过 4096 码元，请用 quote 分段修改。");
			if (before === after)
				throw new ToolHint("after 与原文相同，请改写或跳过。");
			return {
				patchId: await port.propose(target, { after, zh, rationale }, signal),
			};
		},
	);
}

function readTool(
	port: WorkspacePort,
	read: ReadSet,
	include: (
		zh?: boolean,
	) => (id: SelectionTarget["anchor"]["blockId"]) => boolean,
) {
	return tool(
		"read_blocks",
		"按 ID 读块，zh:true 同读配对中文。环境含图注等子块，标题 ID 读整章（含子节）。分页用 next 原样续取。",
		z.strictObject({
			ids: z.array(blockId).min(1).max(6),
			offset,
			start: offset,
			zh: z.boolean().optional(),
		}),
		async ({ ids, offset, zh, start = 0 }, signal) =>
			read.read(await port.blocks(signal), ids, start, offset, include(zh), zh),
	);
}

function pdfTool(pdf: NonNullable<WorkspacePort["pdf"]>, image: boolean) {
	return tool(
		"view_pdf_page",
		"看当前 PDF 第 N 页及源码块，省略页码看当前页。",
		z.strictObject({ page: z.int().positive().optional() }),
		async ({ page = pdf.page }, signal) => ({
			page,
			translated: pdf.translated,
			...(await pdf.view(page, image, signal)),
		}),
		({ data, ...result }) => {
			const content: (TextContent | ImageContent)[] = [
				{ type: "text", text: JSON.stringify(result) },
			];
			if (data) content.push({ type: "image", mimeType: "image/png", data });
			return content;
		},
	);
}
function fileTools({ files }: WorkspacePort, image: boolean) {
	const tools = [
		tool(
			"list_dir",
			"列项目目录，默认根目录，按 next 续取。",
			z.strictObject({ path: filePath.or(z.literal("")).optional(), offset }),
			({ path = "", offset = 0 }) =>
				page(files.list(path), offset, 40, 1800, { path }),
		),
		tool(
			"read_file",
			"分段读项目文本，按 next 续取。改稿须另读块。",
			z.strictObject({ path: filePath, start: offset }),
			({ path, start = 0 }) => fileChunk(path, files.text(path), start),
		),
		tool(
			"image_info",
			"读图片或 PDF 首页尺寸、格式和字节数，不看画面。",
			z.strictObject({ path: filePath }),
			({ path }, signal) => files.image(path, signal),
		),
	];
	if (image)
		tools.push(
			tool(
				"view_image",
				"看图片或 PDF 首页内容。",
				z.strictObject({ path: filePath }),
				({ path }, signal) => files.view(path, signal),
				({ width, height, data, mimeType }) => [
					{ type: "image", data, mimeType },
					{ type: "text", text: `${width} × ${height} px` },
				],
			),
		);
	return tools;
}

/** Attachments and read permissions belong to a single user question. */
export function paperTools(
	port: WorkspacePort,
	selections: SelectionTarget[],
	image = false,
) {
	const read = new ReadSet();
	const chinese = new Set(
		selections.filter((s) => s.anchor.zh).map((s) => s.anchor.blockId),
	);
	const include =
		(zh?: boolean) => (id: SelectionTarget["anchor"]["blockId"]) =>
			zh ?? chinese.has(id);
	return [
		tool(
			"outline",
			"列出顶层或 parent 标题的子项。标题 n 为子项数，第 N 章/节按标题顺序计。",
			z.strictObject({
				parent: blockId.optional(),
				zh: z.boolean().optional(),
				offset,
			}),
			async ({ parent, zh, offset = 0 }, signal) =>
				outline(await port.blocks(signal), parent, offset, include(zh), zh),
		),
		readTool(port, read, include),
		tool(
			"search",
			"按字面查找，按 next 续取。",
			z.strictObject({ query: z.string().min(1).max(96), offset }),
			async ({ query, offset = 0 }, signal) =>
				search(await port.blocks(signal), query, offset),
		),
		proposeTool(port, selections, read),
		tool(
			"compile_status",
			"最近预览诊断，按 next 续取。",
			z.strictObject({ offset }),
			({ offset = 0 }) => diagnostics(port.current(), offset),
		),
		...fileTools(port, image),
		...(port.pdf ? [pdfTool(port.pdf, image)] : []),
	];
}
