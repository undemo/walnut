import { posix } from "node:path";
import {
	type FilePath,
	LeafError,
	type Question,
	selectionLimit,
} from "@leaf/protocol";
import type { AttachedFile, ProjectFiles } from "@leaf/workspace-port";
import { sourcePath } from "../workspace/files.ts";
import type { Workspace } from "../workspace/workspace.ts";
import { imageInfo, preview, readImage } from "./images.ts";

function unavailable(): never {
	throw new LeafError("file_unavailable", "文件不可用，请重新选择项目文件");
}
export class AgentFiles implements ProjectFiles {
	private ws: Workspace;
	constructor(ws: Workspace) {
		this.ws = ws;
	}
	list(path: FilePath | "") {
		const entries = this.ws.tree();
		if (path && !entries.some((e) => e.path === path && e.directory))
			unavailable();
		return entries
			.filter((e) => posix.dirname(e.path) === (path || "."))
			.map((e) => ({
				path: e.path,
				kind: e.directory ? ("directory" as const) : ("file" as const),
			}))
			.sort((a, b) => a.path.localeCompare(b.path));
	}
	private file(path: FilePath) {
		const entry = this.ws.list().find((e) => e.path === path);
		if (!entry) unavailable();
		return { entry, full: sourcePath(this.ws.root, path) };
	}
	text(path: FilePath) {
		if (!this.file(path).entry.editable) unavailable();
		return this.ws.read(path).text;
	}
	async view(path: FilePath, signal?: AbortSignal) {
		const { full } = this.file(path);
		const { bytes, mime, width, height } = await preview(
			path,
			await readImage(full, signal),
			signal,
		);
		return { width, height, data: bytes.toString("base64"), mimeType: mime };
	}
	async image(path: FilePath, signal?: AbortSignal) {
		const { entry, full } = this.file(path);
		if (!entry.preview) unavailable();
		return imageInfo(path, full, signal);
	}
	async attach(files: Question["files"], anchors: number) {
		const paths = new Set(files?.map((f) => f.path));
		if (paths.size + anchors > selectionLimit.count)
			throw new LeafError("selection_too_large", "文件和选区合计最多 8 项");
		const items: AttachedFile[] = [];
		for (const path of paths) {
			const { entry, full } = this.file(path);
			const info = entry.preview ? await imageInfo(path, full) : undefined;
			items.push({ path, ...info });
		}
		return items;
	}
}
