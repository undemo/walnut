import { lstatSync } from "node:fs";
import { extname } from "node:path";
import { type FilePath, filePath, LeafError } from "@leaf/protocol";
import { target } from "../workspace/batch.ts";
import { texPaths } from "../workspace/blocks.ts";
import type { Workspace } from "../workspace/workspace.ts";
import { destination } from "./files.ts";
import { prepare } from "./images.ts";

function unique(base: string, taken: (name: string) => boolean) {
	let candidate = base;
	for (let i = 2; taken(candidate); i++) candidate = `${base}-${i}`;
	return candidate;
}
function snippet(ws: Workspace, path: FilePath) {
	const name =
		path
			.split("/")
			.at(-1)
			?.replace(/\.[^.]+$/, "") ?? "";
	const slug =
		name
			.toLowerCase()
			.replace(/[^a-z0-9]+/g, "-")
			.replace(/^-|-$/g, "") || "image";
	const labels = new Set(
		texPaths(ws).flatMap((p) =>
			Array.from(
				ws.read(p).text.matchAll(/\\label\s*\{([^}]+)\}/g),
				(m) => m[1],
			),
		),
	);
	const label = unique(`fig:${slug}`, (s) => labels.has(s));
	return String.raw`

\begin{figure}[htbp]
  \centering
  \includegraphics[width=0.9\linewidth]{${path}}
  \caption{Caption}
  \label{${label}}
\end{figure}

`;
}
function available(root: string, dir: string, name: string) {
	const ext = extname(name),
		base = (dir ? `${dir}/` : "") + name.slice(0, name.length - ext.length);
	const next = unique(base, (p) => {
		const stat = lstatSync(target(root, filePath.parse(p + ext)), {
			throwIfNoEntry: false,
		});
		if (stat?.isSymbolicLink())
			throw new LeafError("path_outside_project", "拒绝符号链接");
		return !!stat;
	});
	return filePath.parse(next + ext);
}

/** Serialize uploads per project so concurrent names are reserved only after successful publication. */
export class AssetService {
	private tail: Promise<void> = Promise.resolve();
	private ws: Workspace;
	constructor(ws: Workspace) {
		this.ws = ws;
	}
	upload(name: string, dir: string | null, bytes: Buffer) {
		const task = this.tail.then(() => this.store(name, dir, bytes));
		this.tail = task.then(
			() => {},
			() => {},
		);
		return task;
	}
	private async store(name: string, dir: string | null, bytes: Buffer) {
		const ws = this.ws;
		const asset = await prepare(name, bytes);
		const folder = dir ?? (asset.figure ? "figures" : "");
		if (asset.figure && /[#$%&{}~^]/.test(folder))
			throw new LeafError("invalid_params", "目录含 LaTeX 特殊字符，请先改名");
		const path = available(ws.root, folder, asset.name);
		if (dir !== null) destination(ws.root, path);
		await ws.apply("user", {
			revision: ws.revision,
			before: null,
			writes: [{ path, bytes: asset.bytes, executable: false }],
		});
		return { path, snippet: asset.figure ? snippet(ws, path) : null };
	}
}
