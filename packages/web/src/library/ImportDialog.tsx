import type { LibraryClient, LibraryProject } from "@leaf/protocol";
import { useEffect, useState } from "react";
import { Dialog } from "../shell/Dialog.tsx";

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
	const [pending, choose] = useState<{ file: File; entries: string[] }>();
	const [busy, setBusy] = useState(false);
	const [error, warn] = useState("");
	const [controller] = useState(() => new AbortController());
	useEffect(() => () => controller.abort(), [controller]);
	async function create(file?: File, entry = "") {
		if (file && !/\.zip$/i.test(file.name)) return warn("请选择 ZIP 文件");
		setBusy(true);
		warn("");
		try {
			if (!file) {
				const item = await library.create(name.trim());
				location.assign(library.projectUrl(item.id));
				return;
			}
			const title = name.trim() || projectName(file, projects);
			rename(title);
			const item = await library.importZip(
				title,
				file,
				entry,
				controller.signal,
			);
			if (controller.signal.aborted) return;
			if ("entries" in item) {
				choose({ file, entries: item.entries });
				setBusy(false);
			} else location.assign(library.projectUrl(item.id));
		} catch (e) {
			warn(e instanceof Error ? e.message : String(e));
			setBusy(false);
		}
	}
	return (
		<Dialog style="project-dialog" name="新建项目" close={close}>
			<form
				className="import-body"
				onSubmit={(e) => {
					e.preventDefault();
					if (!pending && !busy && name.trim()) void create();
				}}
			>
				<input
					aria-label="项目名称"
					placeholder="项目名称"
					value={name}
					maxLength={80}
					onChange={(e) => rename(e.target.value)}
					disabled={busy}
				/>
				{pending ? (
					<>
						<h2>选择主文件</h2>
						<div className="entry-list">
							{pending.entries.map((entry) => (
								<button
									type="button"
									key={entry}
									disabled={busy}
									onClick={() => create(pending.file, entry)}
								>
									{entry}
								</button>
							))}
						</div>
						<button
							type="button"
							disabled={busy}
							onClick={() => {
								choose(undefined);
								warn("");
							}}
						>
							重新选择 ZIP
						</button>
					</>
				) : (
					<>
						<label className="zip-drop" title="拖入 ZIP 或点击选择">
							<svg
								width="28"
								height="28"
								viewBox="0 0 24 24"
								fill="none"
								stroke="currentColor"
								strokeWidth="1.5"
								strokeLinecap="round"
								strokeLinejoin="round"
								aria-hidden="true"
							>
								<path d="M12 16V3m-5 5 5-5 5 5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4" />
							</svg>
							<span>{busy ? "正在创建…" : "ZIP"}</span>
							<input
								type="file"
								aria-label="上传 ZIP 模板"
								accept=".zip,application/zip"
								disabled={busy}
								onChange={(e) => {
									const file = e.target.files?.[0];
									e.target.value = "";
									if (file) void create(file);
								}}
							/>
						</label>
						<button
							className="create-project"
							type="submit"
							disabled={busy || !name.trim()}
						>
							创建空白项目
						</button>
					</>
				)}
				{error && <p role="alert">{error}</p>}
			</form>
		</Dialog>
	);
}
