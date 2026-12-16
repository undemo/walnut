import type { FileEntry, FilePath } from "@leaf/protocol";
import type { DragEvent } from "react";
import type { DocumentSession } from "./document.ts";
import { requestAction } from "./shell/ActionDialog.tsx";
import type { WorkspaceView } from "./store.ts";

export function parent(path: string) {
	return path.split("/").slice(0, -1).join("/");
}
function child(dir: string, name: string) {
	return (dir ? `${dir}/${name}` : name) as FilePath;
}
export function create(
	ws: WorkspaceView,
	dir: string,
	kind: "file" | "directory",
) {
	requestAction({
		title: kind === "file" ? "新建文件（含扩展名）" : "新建文件夹",
		initial: "",
		submit: "创建",
		run: (name) => {
			const path = child(dir, name);
			ws.rpc
				.call("fs.create", { path, kind })
				.then(() => {
					if (kind === "file") void ws.open(path);
				})
				.catch(ws.fault);
		},
	});
}
function rename(ws: WorkspaceView, from: FilePath, to: FilePath) {
	ws.settle()
		.then(() => ws.rpc.call("fs.rename", { from, to }))
		.catch(ws.fault);
}
function attach(ws: WorkspaceView, path: FilePath) {
	ws.agent.selections.file(path);
	ws.agent.show(true);
}
export function fileActions(ws: WorkspaceView, { path, directory }: FileEntry) {
	const actions = directory
		? [
				{ label: "新建文件", run: () => create(ws, path, "file") },
				{ label: "新建文件夹", run: () => create(ws, path, "directory") },
			]
		: [{ label: "添加到 Agent", run: () => attach(ws, path) }];
	actions.push(
		{
			label: "重命名",
			run: () =>
				requestAction({
					title: "重命名",
					initial: path.slice(path.lastIndexOf("/") + 1),
					message: "重命名后请手动更新引用。",
					submit: "保存",
					run: (name) => rename(ws, path, child(parent(path), name)),
				}),
		},
		{
			label: "删除",
			run: () =>
				requestAction({
					title: `删除${directory ? "文件夹" : "文件"}`,
					message: `删除 ${path}${directory ? " 和所有内容" : ""}？请手动更新引用。空文件夹不纳入历史。`,
					submit: "删除",
					run: () =>
						ws
							.settle()
							.then(() => ws.rpc.call("fs.delete", { path }))
							.catch(ws.fault),
				}),
		},
	);
	return actions;
}

type Target =
	| { dir: string }
	| { agent: true }
	| { editor: DocumentSession | null };
export async function upload(ws: WorkspaceView, files: File[], target: Target) {
	const editor = "editor" in target ? target.editor : null;
	const mark = { pos: editor?.view.state.selection.main.head ?? 0 };
	editor?.dropCursors.add(mark);
	if ("agent" in target) ws.agent.show(true);
	for (const file of files) {
		const id = crypto.randomUUID();
		const progress = (loaded: number | null) =>
			ws.transfers.setState({
				[id]: { name: file.name, loaded, total: file.size },
			});
		progress(0);
		try {
			const { path, snippet } = await ws.rpc.upload(
				file,
				"dir" in target ? target.dir : undefined,
				progress,
			);
			if ("agent" in target) attach(ws, path);
			if (
				editor?.view.dom.isConnected &&
				snippet &&
				editor.path.toLowerCase().endsWith(".tex")
			)
				editor.view.dispatch({
					changes: { from: mark.pos, insert: snippet },
					scrollIntoView: true,
					userEvent: "input.drop",
				});
		} catch (e) {
			ws.fault(`${file.name} · ${e}`);
		} finally {
			const rest = { ...ws.transfers.getState() };
			delete rest[id];
			ws.transfers.setState(rest, true);
		}
	}
	editor?.dropCursors.delete(mark);
}
const format = "application/x-leaf-path";
export const previewFormat = "application/x-walnut-preview";
export function draggable(path: FilePath, preview = false) {
	return {
		draggable: true,
		onDragStart: (e: DragEvent) => {
			e.dataTransfer.setData(format, path);
			if (preview) e.dataTransfer.setData(previewFormat, path);
		},
	};
}
export function drop(ws: WorkspaceView, target: Target) {
	function handle(e: DragEvent) {
		const data = e.dataTransfer;
		if ("editor" in target && data.types.includes(previewFormat)) return;
		if (!data.types.includes("Files") && !data.types.includes(format)) return;
		e.preventDefault();
		e.stopPropagation();
		if (e.type !== "drop") return;
		const path = data.getData(format);
		if (!path) return void upload(ws, Array.from(data.files), target);
		const entry = ws.store.getState().files.find((f) => f.path === path);
		if (!entry) return;
		if ("agent" in target && !entry.directory) attach(ws, entry.path);
		if ("dir" in target) {
			const to = child(target.dir, path.slice(path.lastIndexOf("/") + 1));
			if (to !== path)
				requestAction({
					title: "移动",
					message: `将 ${path} 移至 ${to}？请手动更新引用。`,
					submit: "移动",
					run: () => rename(ws, entry.path, to),
				});
		}
	}
	return "editor" in target
		? { onDragOverCapture: handle, onDropCapture: handle }
		: { onDragOver: handle, onDrop: handle };
}
