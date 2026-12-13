import type { FileEntry, FilePath } from "@leaf/protocol";
import { useMemo, useRef, useState } from "react";
import { useStore } from "zustand";
import { create, draggable, drop, parent, upload } from "./file-actions.ts";
import type { WorkspaceView } from "./store.ts";
import "./files.css";

type Props = { workspace: WorkspaceView };
type Tree = Props & {
	childrenByDir: Map<string, FileEntry[]>;
	preview: (path: FilePath) => void;
	active: FilePath | undefined;
};

function Branch({ dir, ...tree }: Tree & { dir: string }) {
	const { workspace: ws, childrenByDir, preview, active } = tree;
	return childrenByDir
		.get(dir)
		?.map(({ path, editable, preview: image, directory }) => {
			const name = path.split("/").at(-1);
			const attrs = { title: path, "data-file": path, ...draggable(path) };
			return directory ? (
				<details key={path} open {...drop(ws, { dir: path })}>
					<summary {...attrs}>{name}</summary>
					<Branch {...tree} dir={path} />
				</details>
			) : (
				<button
					type="button"
					key={path}
					{...attrs}
					className={active === path ? "selected" : ""}
					onClick={() => {
						if (editable) void ws.open(path);
						else if (image) preview(path);
						else window.open(ws.rpc.fileUrl(path), "_blank", "noopener");
					}}
				>
					{name}
				</button>
			);
		});
}
const creations = [
	["file", "新建文件", "＋"],
	["directory", "新建文件夹", "⊞"],
] as const;
function Toolbar({ workspace: ws }: Props) {
	const input = useRef<HTMLInputElement>(null);
	return (
		<div className="file-actions subhead">
			<span>文件树</span>
			{creations.map(([kind, label, glyph]) => (
				<button
					key={kind}
					type="button"
					title={label}
					aria-label={label}
					onClick={() => create(ws, "", kind)}
				>
					{glyph}
				</button>
			))}
			<button
				type="button"
				title="上传"
				aria-label="上传"
				onClick={() => input.current?.click()}
			>
				↑
			</button>
			<input
				hidden
				multiple
				ref={input}
				type="file"
				onChange={(e) => {
					if (e.target.files)
						void upload(ws, Array.from(e.target.files), { dir: "" });
					e.target.value = "";
				}}
			/>
		</div>
	);
}
export function FileTree({ workspace }: Props) {
	const files = useStore(workspace.store, (s) => s.files);
	const active = useStore(workspace.store, (s) => s.active?.path);
	const [path, set] = useState<FilePath>();
	const dialog = useRef<HTMLDialogElement>(null);
	const childrenByDir = useMemo(
		() => Map.groupBy(files, (f) => parent(f.path)),
		[files],
	);
	return (
		<>
			<Toolbar workspace={workspace} />
			<Branch
				workspace={workspace}
				childrenByDir={childrenByDir}
				active={active}
				dir=""
				preview={(file) => {
					set(file);
					dialog.current?.showModal();
				}}
			/>
			<dialog aria-label="图片预览" ref={dialog} onClose={() => set(undefined)}>
				<button type="button" onClick={() => dialog.current?.close()}>
					关闭 · {path}
				</button>
				{path && (
					<img
						alt={path}
						src={workspace.rpc.fileUrl(path, true)}
						onError={() => {
							dialog.current?.close();
							workspace.fault("图片预览失败");
						}}
					/>
				)}
			</dialog>
		</>
	);
}

export function Transfers({ workspace }: Props) {
	const transfers = useStore(workspace.transfers);
	return (
		<div className="transfers" aria-live="polite">
			{Object.entries(transfers).map(([id, { name, total, loaded }]) => (
				<output key={id}>
					{name} ·{" "}
					{loaded === null
						? "处理中"
						: `传输 ${Math.floor((100 * loaded) / (total || 1))}%`}
					<progress max={total || 1} value={loaded ?? undefined} />
				</output>
			))}
		</div>
	);
}
