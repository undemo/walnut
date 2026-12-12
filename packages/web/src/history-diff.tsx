import { diff } from "@codemirror/merge";
import type { RestoreRequest, Result } from "@leaf/protocol";
import { type ReactNode, useMemo, useState } from "react";
import "./history-diff.css";

type FileDiff = Result<"history.diff">["files"][number];
type Restore = (scope: RestoreRequest["scope"]) => void;
const labels = { added: "新增", modified: "修改", deleted: "删除" };
const letters = { added: "A", modified: "M", deleted: "D" };

function highlight(text: string, ranges: [number, number][]) {
	const parts: ReactNode[] = [];
	let start = 0;
	for (const [from, to] of ranges) {
		if (from === to) continue;
		parts.push(
			text.slice(start, from),
			<mark key={from}>{text.slice(from, to)}</mark>,
		);
		start = to;
	}
	parts.push(text.slice(start));
	return parts;
}

function Revert({
	scope,
	restore,
	children,
}: {
	scope: Parameters<Restore>[0] | null;
	restore: Restore;
	children: string;
}) {
	return (
		scope && (
			<button type="button" className="rollback" onClick={() => restore(scope)}>
				{children}
			</button>
		)
	);
}

export function TextDiff({
	labels = ["历史", "当前"],
	before,
	after,
}: {
	labels?: [string, string];
	before: string | undefined;
	after: string | undefined;
}) {
	const changes = useMemo(
		() =>
			before !== undefined && after !== undefined
				? diff(before, after, { scanLimit: 500 })
				: [],
		[before, after],
	);

	return (
		<>
			{before !== undefined && (
				<pre title={labels[0]} className="old">
					{highlight(
						before,
						changes.map((c) => [c.fromA, c.toA]),
					)}
				</pre>
			)}
			{after !== undefined && (
				<pre title={labels[1]} className="new">
					{highlight(
						after,
						changes.map((c) => [c.fromB, c.toB]),
					)}
				</pre>
			)}
		</>
	);
}

type ParagraphProps = { block: FileDiff["blocks"][number]; restore: Restore };
function Paragraph({ block, restore }: ParagraphProps) {
	const { before, after, restore: scope } = block;
	return (
		<article>
			<div className="actions">
				<strong>
					{labels[block.change]}
					{block.moved && " · 移动"}
				</strong>
				<Revert scope={scope} restore={restore}>
					回滚此段
				</Revert>
			</div>
			<TextDiff before={before?.text} after={after?.text} />
			{!after && <p>原块已丢失，可查看原文或回滚文件。</p>}
		</article>
	);
}

function FileIcon({ file }: { file: FileDiff }) {
	const ext = file.path.split(".").at(-1)?.toLowerCase();
	if (ext === "tex" || ext === "json")
		return (
			<i aria-hidden="true" className={ext}>
				{ext === "tex" ? "T" : "{}"}
			</i>
		);
	return (
		<svg
			className={file.binary ? "binary" : ""}
			aria-hidden="true"
			width="16"
			height="18"
			viewBox="0 0 16 18"
			fill="none"
			stroke="currentColor"
			strokeWidth="1.3"
		>
			<path d="M3 1h6l4 4v12H3z M9 1v5h4" />
			<path d={file.binary ? "m4 14 3-4 2 2 2-2 2 3" : "M5 9h6M5 12h5"} />
		</svg>
	);
}
function FileRow({ file }: { file: FileDiff }) {
	const at = file.path.lastIndexOf("/");
	const name = file.path.slice(at + 1);
	return (
		<summary title={file.path}>
			<FileIcon file={file} />
			<span>{name}</span>
			{at >= 0 && <small>{file.path.slice(0, at)}</small>}
			<b className={file.change} title={labels[file.change]}>
				{letters[file.change]}
			</b>
		</summary>
	);
}

function FileChanges({ file, restore }: { file: FileDiff; restore: Restore }) {
	const { restore: scope } = file;
	const [open, toggle] = useState(false);
	return (
		<details
			className="file-change"
			data-path={file.path}
			onToggle={(e) => toggle(e.currentTarget.open)}
		>
			<FileRow file={file} />
			<div className="actions">
				<small>
					{labels[file.change]}
					{file.binary
						? " · 二进制文件"
						: file.blocks.length > 0 && ` · ${file.blocks.length} 段`}
				</small>
				<Revert scope={scope} restore={restore}>
					回滚文件
				</Revert>
			</div>
			{open &&
				file.blocks.map((block, i) => (
					<Paragraph
						key={`${block.before?.block.id ?? block.after?.block.id}-${i}`}
						block={block}
						restore={restore}
					/>
				))}
		</details>
	);
}

export function Differences({
	files,
	restore,
}: {
	files: FileDiff[];
	restore: Restore;
}) {
	if (!files.length) return <p>与所选版本相同</p>;
	return files.map((file) => (
		<FileChanges key={file.path} file={file} restore={restore} />
	));
}
