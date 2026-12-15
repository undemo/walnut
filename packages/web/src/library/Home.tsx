import type {
	LabelChange,
	LibraryClient,
	LibraryLabel,
	LibraryProject,
} from "@leaf/protocol";
import { useEffect, useLayoutEffect, useState } from "react";
import { useStore } from "zustand";
import { type Preferences, preferences } from "../settings/preferences.ts";
import { Settings } from "../settings/Settings.tsx";
import { binding, combination } from "../shell/keys.ts";
import { Gear } from "../shell/Topbar.tsx";
import { ImportDialog } from "./ImportDialog.tsx";
import { Project, TagDialog } from "./Projects.tsx";
import "./home.css";
import { LabelRows } from "./Labels.tsx";

type Filter = string;
const recent = (p: LibraryProject) =>
	Number(localStorage.getItem(`walnut.recent.${p.id}`));
function group(projects: LibraryProject[], key: Filter) {
	switch (key) {
		case "all":
			return projects;
		case "dual":
			return projects.filter((p) => p.bilingual);
		case "recent":
			return projects.filter(recent).sort((a, b) => recent(b) - recent(a));
		default:
			return projects.filter((p) => p.tags.includes(key));
	}
}
type Filters = {
	labels: LibraryLabel[];
	change: (change: LabelChange) => Promise<void>;
	projects: LibraryProject[];
	filter: Filter;
	choose: (key: Filter) => void;
};
function Filters({ labels, change, projects, filter, choose }: Filters) {
	const shortcuts = {
		all: "全部项目",
		dual: "含中文双语稿",
		recent: "最近打开",
	} as const;
	return (
		<aside className="filters">
			{(Object.keys(shortcuts) as (keyof typeof shortcuts)[]).map((key) => (
				<button
					type="button"
					key={key}
					aria-current={filter === key}
					onClick={() => choose(key)}
				>
					{shortcuts[key]}
					<small>{group(projects, key).length}</small>
				</button>
			))}
			<LabelRows
				labels={labels}
				change={change}
				filter={filter}
				choose={choose}
				projects={projects}
			/>
		</aside>
	);
}

function Bar({
	prefs,
	settings,
}: {
	prefs: Preferences;
	settings: () => void;
}) {
	return (
		<header className="topbar">
			<div>
				<span className="brand">
					<i />
					walnut
				</span>
			</div>
			<h2>项目主页</h2>
			<div>
				<button
					type="button"
					title="切换明暗"
					onClick={() =>
						prefs.state.setState({
							mode:
								document.documentElement.dataset.mode === "dark"
									? "light"
									: "dark",
						})
					}
				>
					<svg
						aria-hidden="true"
						width="18"
						height="18"
						viewBox="0 0 20 20"
						fill="none"
						stroke="currentColor"
						strokeWidth="1.6"
					>
						<path d="M9 2a8 8 0 1 0 9 9A7 7 0 0 1 9 2Z" />
					</svg>
				</button>
				<button type="button" title="设置" onClick={settings}>
					<Gear />
				</button>
			</div>
		</header>
	);
}
function Toolbar({
	prefs,
	query,
	search,
	create,
}: {
	prefs: Preferences;
	query: string;
	search: (q: string) => void;
	create: () => void;
}) {
	const list = useStore(prefs.state, (s) => s.list);
	return (
		<div className="library-tools">
			<label>
				<svg
					width="16"
					height="16"
					aria-hidden="true"
					viewBox="0 0 20 20"
					fill="none"
					stroke="currentColor"
					strokeWidth="2"
				>
					<circle cx="8" cy="8" r="6" />
					<path d="m13 13 5 5" />
				</svg>
				<input
					type="search"
					aria-label="搜索项目"
					placeholder="搜索项目名称或标签…"
					value={query}
					onChange={(e) => search(e.target.value)}
				/>
			</label>
			<div className="views">
				{["封面视图", "列表视图"].map((label, index) => (
					<button
						type="button"
						key={label}
						aria-pressed={!!index === list}
						onClick={() => prefs.state.setState({ list: !!index })}
					>
						{label}
					</button>
				))}
			</div>
			<button
				type="button"
				className="create-project"
				aria-label="新建项目"
				onClick={create}
			>
				＋ 新建项目
			</button>
		</div>
	);
}
type Modal = "settings" | "new" | LibraryProject | null;
export function Home({ library }: { library: LibraryClient }) {
	const [prefs] = useState(preferences);
	useLayoutEffect(prefs.mount, []);
	const list = useStore(prefs.state, (s) => s.list);
	const [labels, show] = useState<LibraryLabel[]>([]);
	const [projects, set] = useState<LibraryProject[]>();
	const [error, warn] = useState("");
	const [filter, choose] = useState<Filter>("all");
	const [query, search] = useState("");
	const [modal, open] = useState<Modal>(null);
	useEffect(() => {
		const controller = new AbortController();
		const legacy = prefs.state.getState().labels;
		Promise.all([
			library.list(controller.signal),
			library.labels({ kind: "init", legacy }),
		])
			.then(([items, tags]) => {
				if (controller.signal.aborted) return;
				show(tags);
				set(items);
				if (legacy) prefs.state.setState({ labels: undefined });
			})
			.catch((e) => {
				if (!controller.signal.aborted) warn(String(e));
			});
		return () => controller.abort();
	}, [library, prefs]);
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (
				!modal &&
				combination(e) === binding("settings", prefs.state.getState().keys)
			) {
				e.preventDefault();
				open("settings");
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [prefs, modal]);
	async function change(update: LabelChange) {
		const next = await library.labels(update);
		show(next);
		if (update.kind === "delete") {
			if (update.id === filter) choose("all");
			set((items) =>
				items?.map((p) => ({
					...p,
					tags: p.tags.filter((t) => t !== update.id),
				})),
			);
		}
	}
	const filtered = group(projects ?? [], filter).filter((p) =>
		[
			p.name,
			p.template,
			...labels.filter((l) => p.tags.includes(l.id)).map((l) => l.name),
		]
			.join(" ")
			.toLowerCase()
			.includes(query.trim().toLowerCase()),
	);
	const close = () => open(null);
	return (
		<main className="library">
			<Bar prefs={prefs} settings={() => open("settings")} />
			<div className="library-body">
				<Filters
					labels={labels}
					change={change}
					filter={filter}
					choose={choose}
					projects={projects ?? []}
				/>
				<section className="catalog">
					<Toolbar
						prefs={prefs}
						query={query}
						search={search}
						create={() => open("new")}
					/>
					<div className="catalog-scroll">
						{error && <p role="alert">{error}</p>}
						{!error && !filtered.length && (
							<p className="empty">
								{!projects
									? "正在读取项目…"
									: projects.length
										? "没有匹配的项目"
										: "项目库为空，点击「新建项目」开始写作。"}
							</p>
						)}
						{list && !!filtered.length && (
							<div className="list-head">
								<span>项目名称</span>
								<span>标签</span>
								<span>语言状态</span>
								<span>页数 / 模板</span>
								<span>最近修改</span>
							</div>
						)}
						<div className={list ? "project-list" : "waterfall"}>
							{filtered.map((p) => (
								<Project
									key={p.id}
									project={p}
									library={library}
									labels={labels}
									edit={() => open(p)}
									deleted={() =>
										set((all) => all?.filter((a) => a.id !== p.id))
									}
									renamed={(item) =>
										set((all) => all?.map((a) => (a.id === p.id ? item : a)))
									}
								/>
							))}
						</div>
					</div>
				</section>
			</div>
			{modal === "settings" ? (
				<Settings prefs={prefs} library={library} close={close} />
			) : modal === "new" ? (
				<ImportDialog
					library={library}
					projects={projects ?? []}
					close={close}
				/>
			) : (
				modal && (
					<TagDialog
						project={modal}
						labels={labels}
						library={library}
						close={close}
						changed={(p) =>
							set((all) => all?.map((a) => (a.id === p.id ? p : a)))
						}
					/>
				)
			)}
		</main>
	);
}
