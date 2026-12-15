import type {
	LibraryClient,
	LibraryProject,
	TexDownload,
	ZipDraft,
} from "@leaf/protocol";
import { useEffect, useState } from "react";
import { Dialog } from "../shell/Dialog.tsx";
import { size, total } from "../tex.ts";

function projectName(file: File, projects: LibraryProject[]) {
	const stem = file.name.slice(0, -4).trim().slice(0, 80);
	const names = new Set(projects.map((p) => p.name));
	let name = stem;
	for (let n = 2; names.has(name); n++) {
		const suffix = ` (${n})`;
		name = stem.slice(0, 80 - suffix.length) + suffix;
	}
	return name;
}

function Missing({ items }: { items: TexDownload[] }) {
	const [open, toggle] = useState(false);
	return (
		<div className="zip-missing">
			<div>
				<span>
					需下载 {items.length} 项 · {size(total(items))}
				</span>
				<button
					type="button"
					aria-expanded={open}
					onClick={() => toggle(!open)}
				>
					{open ? "收起 ▾" : "查看 ▸"}
				</button>
			</div>
			{open && (
				<section>
					{items.map((item) => (
						<div key={item.name}>
							<code>{item.name}</code>
							<span>{size(item.bytes)}</span>
						</div>
					))}
				</section>
			)}
		</div>
	);
}

function Upload({
	file,
	choose,
	busy,
}: {
	file: File | undefined;
	choose: (file: File) => void;
	busy: boolean;
}) {
	return (
		<label
			className={file ? "zip-file" : "zip-drop"}
			title="拖入 ZIP 或点击选择"
		>
			<svg
				width={file ? 15 : 28}
				height={file ? 15 : 28}
				viewBox="0 0 24 24"
				fill="none"
				stroke="currentColor"
				strokeWidth="1.5"
				strokeLinecap="round"
				strokeLinejoin="round"
				aria-hidden="true"
			>
				<path
					d={
						file
							? "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8Z M14 2v6h6"
							: "M12 16V3m-5 5 5-5 5 5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4"
					}
				/>
			</svg>
			{file ? (
				<>
					<span>{file.name}</span>更换
				</>
			) : (
				"ZIP"
			)}
			<input
				type="file"
				aria-label="上传 ZIP 模板"
				accept=".zip,application/zip"
				disabled={busy}
				onChange={(e) => {
					const file = e.target.files?.[0];
					e.target.value = "";
					if (file) choose(file);
				}}
			/>
		</label>
	);
}

export function ImportDialog({
	library,
	projects,
	close,
}: {
	library: LibraryClient;
	projects: LibraryProject[];
	close: () => void;
}) {
	const [name, rename] = useState("");
	const [file, select] = useState<File>();
	const [entries, choose] = useState<string[]>();
	const [draft, set] = useState<ZipDraft>();
	const [busy, setBusy] = useState(false);
	const [error, warn] = useState("");
	const [controller] = useState(() => new AbortController());
	useEffect(() => () => controller.abort(), [controller]);
	useEffect(
		() => () => {
			if (draft) void library.discardZip(draft.id).catch(() => {});
		},
		[library, draft],
	);

	async function inspect(next: File, entry = "") {
		if (!/\.zip$/i.test(next.name)) return warn("请选择 ZIP 文件");
		warn("");
		setBusy(true);
		set(undefined);
		choose(undefined);
		try {
			const result = await library.inspectZip(next, entry, controller.signal);
			if (!name.trim() || (file && name === projectName(file, projects)))
				rename(projectName(next, projects));
			select(next);
			if ("entries" in result) choose(result.entries);
			else set(result);
		} catch (e) {
			select(undefined);
			warn(e instanceof Error ? e.message : String(e));
		} finally {
			setBusy(false);
		}
	}
	async function create() {
		setBusy(true);
		warn("");
		try {
			const item = draft
				? await library.createZip(name.trim(), draft.id)
				: await library.create(name.trim());
			location.assign(library.projectUrl(item.id));
		} catch (e) {
			if (file) await inspect(file);
			warn(e instanceof Error ? e.message : String(e));
			setBusy(false);
		}
	}
	const disabled = busy || !name.trim() || !!entries;
	return (
		<Dialog style="project-dialog" name="新建项目" close={close}>
			<form
				className="import-body"
				onSubmit={(e) => {
					e.preventDefault();
					if (!disabled) void create();
				}}
			>
				<h2>
					新建项目
					<button type="button" aria-label="关闭" onClick={close}>
						×
					</button>
				</h2>
				<input
					aria-label="项目名称"
					placeholder="项目名称"
					value={name}
					maxLength={80}
					onChange={(e) => rename(e.target.value)}
					disabled={busy}
				/>
				<Upload file={file} choose={inspect} busy={busy} />
				{entries && file ? (
					<>
						<h2>选择主文件</h2>
						<div className="entry-list">
							{entries.map((entry) => (
								<button
									type="button"
									key={entry}
									disabled={busy}
									onClick={() => inspect(file, entry)}
								>
									{entry}
								</button>
							))}
						</div>
					</>
				) : (
					<>
						{draft && draft.items.length > 0 && <Missing items={draft.items} />}
						<button
							className="create-project"
							type="submit"
							disabled={disabled}
						>
							{busy ? "处理中…" : draft ? "创建" : "创建空白项目"}
						</button>
					</>
				)}
				{error && <p role="alert">{error}</p>}
			</form>
		</Dialog>
	);
}
