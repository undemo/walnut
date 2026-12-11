import type { FileEntry } from "@leaf/protocol";
import { useStore } from "zustand";
import type { WorkspaceView } from "./store.ts";

interface Folder {
	folders: Map<string, Folder>;
	files: FileEntry[];
}
function tree(files: FileEntry[]) {
	const root: Folder = { folders: new Map(), files: [] };
	for (const entry of files) {
		let dir = root;
		for (const name of entry.path.split("/").slice(0, -1)) {
			const child = dir.folders.get(name) ?? { folders: new Map(), files: [] };
			dir.folders.set(name, child);
			dir = child;
		}
		dir.files.push(entry);
	}
	return root;
}
function Branch({
	folder,
	workspace,
}: {
	folder: Folder;
	workspace: WorkspaceView;
}) {
	const active = useStore(workspace.store, (s) => s.active?.path);
	return (
		<>
			{[...folder.folders].map(([name, child]) => (
				<details key={name} open>
					<summary>{name}</summary>
					<Branch folder={child} workspace={workspace} />
				</details>
			))}
			{folder.files.map((f) => (
				<button
					type="button"
					title={f.path}
					key={f.path}
					className={active === f.path ? "selected" : ""}
					disabled={!f.editable}
					onClick={() => workspace.open(f.path)}
				>
					{f.path.split("/").at(-1)}
				</button>
			))}
		</>
	);
}
export function FileTree({ workspace }: { workspace: WorkspaceView }) {
	const files = useStore(workspace.store, (s) => s.files);
	return (
		<nav>
			<h2>项目文件</h2>
			<Branch folder={tree(files)} workspace={workspace} />
		</nav>
	);
}
