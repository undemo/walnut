import type { AgentTool } from "@earendil-works/pi-agent-core";
import { blockId, LeafError, type ToolName, version } from "@leaf/protocol";
import type { SelectionTarget, WorkspacePort } from "@leaf/workspace-port";
import { z } from "zod";
import { diagnostics, outline, ReadSet, search, ToolHint } from "./queries.ts";

const offset = version.optional();
const edit = z.strictObject({
	selection: z.int().min(1).max(8).optional(),
	blockId: blockId.optional(),
	quote: z.string().min(1).max(4096).optional(),
	after: z.string().max(4096),
	rationale: z.string().max(160).optional(),
});

function hint(error: unknown) {
	if (error instanceof ToolHint) return error.message;
	if (error instanceof LeafError) {
		if (error.code === "anchor_lost" || error.code === "version_conflict")
			return "原文已变化，请重新 read_blocks 定位目标。";
		if (error.code === "file_unavailable")
			return "文件已不可用，请用 outline 重新查询。";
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

function tool<T extends z.ZodObject>(
	name: ToolName,
	description: string,
	schema: T,
	run: (params: z.output<T>, signal?: AbortSignal) => Promise<object> | object,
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
				const text = JSON.stringify(data);
				const summary =
					"items" in data && Array.isArray(data.items)
						? `返回 ${data.items.length} 项`
						: "已完成";
				return {
					content: [{ type: "text", text }],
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
		"用 selection 编号或已读 blockId 提案。改局部给唯一 quote，改整块省略 quote。after 是替换文本。",
		edit,
		async ({ selection, blockId, quote, after, rationale }, signal) => {
			const target =
				selection && !blockId && !quote
					? selections[selection - 1]
					: !selection && blockId
						? read.target(blockId, quote)
						: undefined;
			if (!target)
				throw new ToolHint(
					"指定有效的本轮 selection 编号，或单独使用 blockId 和可选 quote。",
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
				patchId: await port.propose(target, { after, rationale }, signal),
			};
		},
	);
}

/** Attachments and read permissions belong to a single user question. */
export function paperTools(port: WorkspacePort, selections: SelectionTarget[]) {
	const read = new ReadSet();
	return [
		tool(
			"outline",
			"列出顶层或 parent 标题的子项。标题 n 为子项数，第 N 章/节按标题顺序计。",
			z.strictObject({ parent: blockId.optional(), offset }),
			async ({ parent, offset = 0 }, signal) =>
				outline(await port.blocks(signal), parent, offset),
		),
		tool(
			"read_blocks",
			"按 ID 读块，标题 ID 直接读整章（含子节）。分页用 next 原样续取。",
			z.strictObject({
				ids: z.array(blockId).min(1).max(6),
				offset,
				start: offset,
			}),
			async ({ ids, offset, start = 0 }, signal) =>
				read.read(await port.blocks(signal), ids, start, offset),
		),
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
	];
}
