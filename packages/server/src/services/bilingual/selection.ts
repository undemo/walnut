import {
	type AgentAnchor,
	type Anchor,
	type BlockId,
	type FilePath,
	LeafError,
	texPath,
} from "@leaf/protocol";
import type { Workspace } from "../../workspace/workspace.ts";
import type { FileSync } from "./file.ts";
import type { BilingualService } from "./service.ts";
import { shadow } from "./storage.ts";
import type { View } from "./view.ts";

export async function aligned(
	ws: Workspace,
	service: BilingualService | undefined,
	path: FilePath,
) {
	const file = await service?.file(path);
	if (file) {
		for (const side of [file.v.zh, file.v.en])
			ws.blocks.check(side.path, side.version);
	}
	return file;
}

/** Translation segments omit nested prose. Agent edits address the entire source range. */
export function sourcePart(side: View["en"], id: BlockId) {
	const part = side.parts.find((b) => b.id === id);
	if (!part) return;
	const { from, to } = part.range;
	return { ...part, text: side.text.slice(from, to) };
}

export function paired(file: FileSync | undefined, id: BlockId) {
	const row = file?.rows.find((r) => r.en.id === id);
	if (!file || !row) return;
	const part = sourcePart(file.v.zh, row.zh.id);
	if (part) return { id: part.id, text: part.text };
}

function mapping(file: FileSync, id: BlockId) {
	const item = file.entries().find((e) => e.zh?.id === id);
	if (item?.mode === "copy")
		throw new LeafError(
			"selection_copy",
			"仅复制的块不能作为中文选区，请选择正文",
		);
	if (item?.status === "conflict")
		throw new LeafError("selection_conflict", "中英文有冲突，请先审阅");
	if (!item?.en || item.structure)
		throw new LeafError("selection_unpaired", "该中文块尚未配对，请先同步");
	const en = file.v.en.parts.find((b) => b.id === item.en?.id);
	if (!en) throw new LeafError("anchor_lost", "英文原文已变化");
	return en;
}

export async function mapSelection(
	ws: Workspace,
	service: BilingualService | undefined,
	path: FilePath,
	parts: Anchor[],
): Promise<AgentAnchor[]> {
	const file = await aligned(ws, service, texPath.parse(path.slice(9)));
	if (!file) throw new LeafError("file_unavailable", "影子未登记");
	return parts.map(({ path: _path, ...zh }) => {
		const en = mapping(file, zh.blockId);
		return {
			path: file.v.en.path,
			blockId: en.id,
			quote: en.text,
			prefix: "",
			suffix: "",
			zh,
		};
	});
}

export async function verifyChinese(
	ws: Workspace,
	file: FileSync | undefined,
	a: AgentAnchor,
) {
	if (!a.zh) return;
	const target = file && mapping(file, a.zh.blockId);
	if (!target || target.id !== a.blockId)
		throw new LeafError("selection_unpaired", "配对已变化，请重新选择");
	const loc = await ws.resolve({ ...a.zh, path: shadow(a.path) });
	if (
		target.text !== a.quote ||
		loc.status === "lost" ||
		!a.zh.quote ||
		ws.read(loc.path).text.slice(loc.range.from, loc.range.to) !== a.zh.quote
	)
		throw new LeafError("anchor_lost", "中文已变化，请重新选择");
}
