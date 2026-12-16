import type { LibraryClient, LibraryProject } from "@leaf/protocol";
import { type MouseEvent, useState } from "react";
import { Dialog } from "../shell/Dialog.tsx";

export function showMenu(event: MouseEvent<HTMLElement>) {
	const menu = event.currentTarget.querySelector<HTMLElement>(".project-menu");
	if (!menu) return;
	event.preventDefault();
	menu.showPopover();
	menu.style.left = `${Math.max(0, Math.min(event.clientX, window.innerWidth - menu.offsetWidth - 8))}px`;
	menu.style.top = `${Math.max(0, Math.min(event.clientY, window.innerHeight - menu.offsetHeight - 8))}px`;
	menu.querySelector("button")?.focus({ preventScroll: true });
}

function migrate(from: string, to: string) {
	for (const key of [
		`walnut.recent.${from}`,
		`walnut.layout.${from}`,
		`walnut.layout.${from}.history`,
		`walnut.split.${from}`,
	]) {
		const next = key.replace(from, to);
		const value = localStorage.getItem(key);
		if (value !== null) {
			localStorage.setItem(next, value);
			localStorage.removeItem(key);
		} else localStorage.removeItem(next);
	}
}

type Props = {
	project: LibraryProject;
	library: LibraryClient;
	edit: () => void;
	deleted: () => void;
	renamed: (item: LibraryProject) => void;
};

export function ProjectMenu({
	project,
	library,
	edit,
	deleted,
	renamed,
}: Props) {
	const [action, setAction] = useState<"delete" | "rename">();
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const deleting = action === "delete";
	const disabled =
		busy || (!deleting && (!name.trim() || name.trim() === project.name));
	const [error, warn] = useState("");
	const url = library.projectUrl(project.id).href;
	async function submit() {
		setBusy(true);
		try {
			if (deleting) {
				await library.delete(project.id);
				deleted();
			} else {
				const item = await library.rename(project.id, name.trim());
				migrate(project.id, item.id);
				renamed(item);
			}
		} catch (e) {
			warn(e instanceof Error ? e.message : String(e));
			setBusy(false);
		}
	}
	const close = () => setAction(undefined);
	return (
		<>
			<div
				popover="auto"
				onClickCapture={(e) => e.currentTarget.hidePopover()}
				className="project-menu"
				role="menu"
				aria-label={project.name}
				onKeyDown={(e) => {
					if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
					e.preventDefault();
					const buttons = Array.from(
						e.currentTarget.querySelectorAll("button"),
					);
					const i = buttons.indexOf(e.target as HTMLButtonElement);
					buttons[
						(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) %
							buttons.length
					]?.focus();
				}}
			>
				<button
					type="button"
					role="menuitem"
					onClick={() => location.assign(url)}
				>
					打开项目
				</button>
				{window.walnut ? (
					<button
						type="button"
						role="menuitem"
						onClick={() => window.walnut?.reveal(project.id)}
					>
						{window.walnut.platform === "darwin"
							? "在访达中显示"
							: "在资源管理器中显示"}
					</button>
				) : (
					<button
						type="button"
						role="menuitem"
						onClick={() => window.open(url, "_blank", "noopener")}
					>
						在新标签页打开
					</button>
				)}
				<button
					type="button"
					role="menuitem"
					onClick={() => {
						warn("");
						setName(project.name);
						setAction("rename");
					}}
				>
					重命名
				</button>
				<button type="button" role="menuitem" onClick={edit}>
					设置颜色标签
				</button>
				<button
					type="button"
					role="menuitem"
					onClick={() => {
						warn("");
						setAction("delete");
					}}
				>
					删除
				</button>
			</div>
			{action && (
				<Dialog
					style="project-dialog"
					name={deleting ? "删除项目" : "重命名项目"}
					close={close}
				>
					<form
						className="import-body"
						onSubmit={(e) => {
							e.preventDefault();
							if (!disabled) void submit();
						}}
					>
						<h2>{deleting ? project.name : "重命名项目"}</h2>
						{deleting ? (
							<p>无法恢复</p>
						) : (
							<input
								aria-label="项目名称"
								maxLength={80}
								value={name}
								onFocus={(e) => e.currentTarget.select()}
								onChange={(e) => {
									warn("");
									setName(e.target.value);
								}}
								disabled={busy}
							/>
						)}
						{error && <p role="alert">{error}</p>}
						<div className="actions">
							<button type="button" onClick={close} disabled={busy}>
								取消
							</button>
							<button
								className="create-project"
								type="submit"
								disabled={disabled}
							>
								{deleting ? "删除" : busy ? "正在保存…" : "保存"}
							</button>
						</div>
					</form>
				</Dialog>
			)}
		</>
	);
}
