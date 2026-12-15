import type {
	LibraryClient,
	LibraryLabel,
	LibraryProject,
} from "@leaf/protocol";
import { useEffect, useRef, useState } from "react";
import { Dialog } from "../shell/Dialog.tsx";
import { Dot } from "./Labels.tsx";
import { ProjectMenu, showMenu } from "./ProjectMenu.tsx";

const templates = {
	blank: "空白项目",
	"en-ieee": "英文 IEEE",
	"zh-thesis": "中文学位论文",
	zip: "ZIP 模板",
};
const relative = new Intl.RelativeTimeFormat("zh-CN", { numeric: "auto" });
function modified(timestamp: number) {
	const minutes = Math.floor((Date.now() - timestamp) / 60000);
	if (minutes < 1) return "刚刚";
	if (minutes < 60) return relative.format(-minutes, "minute");
	if (minutes < 1440) return relative.format(-Math.floor(minutes / 60), "hour");
	if (minutes < 10080)
		return relative.format(-Math.floor(minutes / 1440), "day");
	return new Date(timestamp).toLocaleDateString();
}
type Props = {
	project: LibraryProject;
	library: LibraryClient;
	labels: LibraryLabel[];
	edit: () => void;
	deleted: () => void;
	renamed: (item: LibraryProject) => void;
};
function useCover({ library, project }: Props) {
	const [cover, set] = useState<{ url: string; pages: number } | null>();
	const ref = useRef<HTMLElement>(null);
	useEffect(() => {
		const node = ref.current;
		if (!node) return;
		const controller = new AbortController();
		let url: string | undefined;
		const observer = new IntersectionObserver(
			(entries) => {
				if (!entries.some((e) => e.isIntersecting)) return;
				observer.disconnect();
				library
					.cover(project.id, controller.signal)
					.then(({ image, pages }) => {
						if (controller.signal.aborted) return;
						url = URL.createObjectURL(image);
						set({ url, pages });
					})
					.catch(() => {
						if (!controller.signal.aborted) set(null);
					});
			},
			{ rootMargin: "120px" },
		);
		observer.observe(node);
		return () => {
			controller.abort();
			observer.disconnect();
			if (url) URL.revokeObjectURL(url);
		};
	}, [library, project.id]);
	return { ref, cover };
}
export function Project(props: Props) {
	const { project: p, library, labels, edit } = props;
	const { ref, cover } = useCover(props);
	const details = [
		cover && `${cover.pages} 页`,
		p.template && templates[p.template],
	]
		.filter(Boolean)
		.join(" · ");
	return (
		<article className="project" ref={ref} onContextMenu={showMenu}>
			<div className="cover">
				{cover ? (
					<img alt="" src={cover.url} />
				) : (
					<span>{cover === null ? "暂无预览" : "正在生成封面…"}</span>
				)}
			</div>
			<a
				href={library.projectUrl(p.id).href}
				className="project-link"
				title={p.name}
			>
				{p.name}
			</a>
			<div className="languages">{p.bilingual && <span>双语</span>}</div>
			<button
				type="button"
				className="tags"
				aria-label={`设置标签 · ${p.name}`}
				onClick={edit}
			>
				{labels
					.filter((l) => p.tags.includes(l.id))
					.map(({ id, name, color }) => (
						<span key={id}>
							<Dot color={color} />
							{name}
						</span>
					))}
				<span className="tag-add">＋{!p.tags.length && " 标签"}</span>
			</button>
			<small className="pages-count">{details}</small>
			<time
				dateTime={new Date(p.modified).toISOString()}
				title={new Date(p.modified).toLocaleString()}
			>
				{modified(p.modified)}
			</time>
			<ProjectMenu {...props} />
		</article>
	);
}

export function TagDialog({
	project,
	library,
	labels,
	close,
	changed,
}: {
	project: LibraryProject;
	library: LibraryClient;
	labels: LibraryLabel[];
	close: () => void;
	changed: (p: LibraryProject) => void;
}) {
	const [selected, toggle] = useState(project.tags);
	const [busy, save] = useState(false);
	const [error, warn] = useState("");
	const title = "设置颜色标签";
	async function submit() {
		save(true);
		warn("");
		try {
			const tags = await library.tags(project.id, selected);
			changed({ ...project, tags });
			close();
		} catch (e) {
			warn(e instanceof Error ? e.message : String(e));
			save(false);
		}
	}
	return (
		<Dialog style="project-dialog" name={title} close={close}>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					void submit();
				}}
			>
				<h2>{title}</h2>

				<p>{project.name}</p>
				<div className="tag-picker">
					{labels.map(({ id, name, color }) => (
						<button
							type="button"
							key={id}
							aria-pressed={selected.includes(id)}
							onClick={() =>
								toggle((s) =>
									s.includes(id) ? s.filter((c) => c !== id) : [...s, id],
								)
							}
						>
							<Dot color={color} />
							{name}
							{selected.includes(id) && " ✓"}
						</button>
					))}
				</div>
				{error && <p role="alert">{error}</p>}
				<div className="actions">
					<button type="button" onClick={close}>
						取消
					</button>
					<button className="create-project" type="submit" disabled={busy}>
						{busy ? "处理中…" : "保存"}
					</button>
				</div>
			</form>
		</Dialog>
	);
}
