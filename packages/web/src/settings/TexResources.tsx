import {
	type TexCategory,
	TexClient,
	type TexDecision,
	type TexItem,
	type TexRemoval,
	type TexState,
	texCategory,
} from "@leaf/protocol";
import { useEffect, useRef, useState } from "react";
import { createStore, useStore } from "zustand";
import { Dialog } from "../shell/Dialog.tsx";
import type { Studio } from "../shell/workspace.ts";
import { percent, size, total, useDownloads } from "../tex.ts";
import { Segments } from "./Controls.tsx";
import "./resources.css";

const labels = {
	fonts: "字体",
	packages: "宏包与文档类",
	bibliography: "参考文献样式",
	other: "其他",
};
const modes = { cached: "已缓存", browse: "浏览" };
type Removal = TexRemoval & { name?: string | undefined };

function Confirm({
	request,
	close,
	remove,
}: {
	request: Removal;
	close: () => void;
	remove: () => void;
}) {
	const { name, projects } = request;
	const title = name ? "确定要删除吗？" : "确定要清空全部缓存吗？";
	return (
		<Dialog style="tex-confirm" name={title} close={close}>
			<div>
				<h3>{title}</h3>
				{projects.length === 0 ? (
					<p>没有项目用到这些资源。</p>
				) : (
					<>
						<p>以下项目用到了{name ? `「${name}」` : "已缓存的资源"}：</p>
						<ul>
							{projects.map((project) => (
								<li key={project}>{project}</li>
							))}
						</ul>
					</>
				)}
				<div className="actions">
					<button type="button" className="tex-soft" onClick={close}>
						取消
					</button>
					<button type="button" className="tex-danger" onClick={remove}>
						{name ? "删除" : "清空全部"}
					</button>
				</div>
			</div>
		</Dialog>
	);
}

function Rows({
	items,
	cached,
	busy,
	progress,
	install,
	remove,
}: {
	items: TexItem[];
	cached: boolean;
	busy: string;
	progress: number;
	install: (name: string) => void;
	remove: (name: string) => void;
}) {
	const [limit, setLimit] = useState(80);
	const next = useRef<HTMLDivElement>(null);
	const more = items.length > limit;
	useEffect(() => {
		if (!more || !next.current) return;
		const observer = new IntersectionObserver(([e]) => {
			if (e?.isIntersecting) setLimit((n) => n + 80);
		});
		observer.observe(next.current);
		return () => observer.disconnect();
	}, [more]);
	return (
		<div className="tex-list">
			{!items.length && (
				<div className="empty">{cached ? "暂无缓存" : "没有匹配的资源"}</div>
			)}
			{items.slice(0, limit).map(({ name, description, bytes, installed }) => (
				<div key={name} className="tex-row">
					<code title={name}>{name}</code>
					<span title={description}>{description}</span>
					<span>{size(bytes)}</span>
					{cached ? (
						<button
							type="button"
							className="tex-delete"
							disabled={!!busy}
							onClick={() => remove(name)}
						>
							删除
						</button>
					) : (
						<div>
							{installed ? (
								<span>已安装</span>
							) : busy === name ? (
								`${progress}%`
							) : (
								<button
									type="button"
									className="tex-soft"
									onClick={() => install(name)}
									disabled={!!busy}
								>
									安装
								</button>
							)}
						</div>
					)}
				</div>
			))}
			{more && <div ref={next} />}
		</div>
	);
}

const noProject = createStore<TexState>(() => ({ hints: [], prefetch: [] }));
type Choice = TexDecision["choice"];
function ProjectNeed({
	studio,
	client,
	issue,
}: {
	studio: Studio;
	client: TexClient;
	issue: TexState["issue"];
}) {
	const { ws } = studio;

	const [installed, done] = useState<string>();
	const transfers = useDownloads(client, !!issue?.installing);
	if (!issue)
		return installed ? (
			<div className="tex-need" data-kind="installed" aria-live="polite">
				<small>已安装</small>
				<div>✓ {installed} · 已启动自动重编</div>
			</div>
		) : null;
	const { kind, id, items, system, label, category, font, installing } = issue;
	const bytes = total(items);
	const received = transfers.reduce(
		(n, t) => (items.some((i) => i.name === t.name) ? n + t.received : n),
		0,
	);
	const progress = percent({ bytes, received });
	const commercial = kind === "commercial";
	const title = {
		large: "当前项目需要",
		commercial: `当前项目缺少商业字体 ${font}`,
		offline: "当前离线，联网后重试",
		damaged: "资源校验失败",
		failed: "下载失败",
	}[kind];
	const name = `${category} ${label}${items.length > 1 ? ` 等 ${items.length} 项` : ""}`;
	async function decide(choice: Choice) {
		try {
			const { applied } = await ws.rpc.call("tex.decide", { id, choice });
			if (applied) {
				done(choice === "system" ? `系统字体 ${system}` : name);
			}
		} catch (e) {
			ws.fault(e);
		}
	}
	return (
		<div className="tex-need" data-kind={kind}>
			<small>{installing ? "正在安装" : title}</small>
			<div>
				{!commercial || installing ? (
					<strong>{name}</strong>
				) : (
					<span>选择替代字体</span>
				)}
				{installing ? (
					<>
						<span>
							{size(received)} / {size(bytes)} · {progress}%
						</span>
						<button
							type="button"
							className="tex-soft"
							onClick={() => decide("cancel")}
						>
							取消
						</button>
					</>
				) : (
					<>
						{system && (
							<button
								type="button"
								className="tex-soft"
								onClick={() => decide("system")}
							>
								系统字体 · {system}
							</button>
						)}
						{bytes > 0 && <span>{size(bytes)}</span>}
						<button
							type="button"
							className="tex-primary"
							onClick={() =>
								decide(commercial || kind === "large" ? "download" : "retry")
							}
						>
							{commercial ? name : kind === "large" ? "安装" : "重试"}
						</button>
					</>
				)}
			</div>
			{installing && <progress max={bytes || 1} value={received} />}
		</div>
	);
}

export function TexResources({
	address,
	studio,
}: {
	address: URL;
	studio?: Studio | undefined;
}) {
	const [client] = useState(() => new TexClient(address));
	const [mode, setMode] = useState<keyof typeof modes>("cached");
	const [category, choose] = useState<TexCategory>("fonts");
	const [query, search] = useState("");
	const [items, set] = useState<TexItem[]>();

	const [error, warn] = useState("");
	const [action, setBusy] = useState("");
	const issue = useStore(studio?.ws.tex ?? noProject, (s) => s.issue);
	const busy = issue?.installing ? "*" : action;
	const [confirmation, confirm] = useState<Removal>();
	const transfers = useDownloads(client, !!busy && busy !== "*");
	const cached = mode === "cached";
	const scope = cached ? undefined : category;
	useEffect(() => {
		if (busy) return;
		const controller = new AbortController();
		client
			.list(scope, controller.signal)
			.then(set)
			.catch((e) => {
				if (!controller.signal.aborted) warn(e.message);
			});
		return () => controller.abort();
	}, [client, scope, busy]);
	async function change(name?: string, install = false, token?: string) {
		setBusy(install && name ? name : "*");
		confirm(undefined);
		warn("");
		try {
			if (install && name) await client.install(name);
			else {
				const result = await client.remove(name, token);
				if (result.confirmation) return confirm({ ...result, name });
			}
		} catch (err) {
			warn(err instanceof Error ? err.message : String(err));
		} finally {
			setBusy("");
		}
	}
	const term = cached ? "" : query.trim().toLowerCase();
	const rows = items?.filter(
		(i) =>
			i.category === category &&
			!issue?.items.some((item) => item.name === i.name) &&
			(!term ||
				`${i.name} ${i.description} ${i.english ?? ""}`
					.toLowerCase()
					.includes(term)),
	);
	return (
		<>
			{studio && <ProjectNeed studio={studio} client={client} issue={issue} />}
			<div className="tex-toolbar">
				<Segments
					name="资源视图"
					items={modes}
					value={mode}
					choose={(m) => {
						if (mode !== m) {
							set(undefined);
							warn("");
						}
						setMode(m);
					}}
				/>
				{cached ? (
					<>
						{items && <span>共 {size(total(items))}</span>}
						<button
							type="button"
							className="tex-soft"
							disabled={!items?.length || !!busy}
							onClick={() => change()}
						>
							清空全部
						</button>
					</>
				) : (
					<input
						type="search"
						aria-label="搜索资源"
						placeholder="搜索名称或用途…"
						value={query}
						onChange={(e) => search(e.target.value)}
					/>
				)}
			</div>
			<div className="tex-tabs">
				{texCategory.options.map((key) => (
					<button
						type="button"
						key={key}
						aria-current={category === key}
						onClick={() => {
							if (!cached && key !== category) {
								set(undefined);
								warn("");
							}
							choose(key);
						}}
					>
						{labels[key]}
						{cached && items && (
							<small>
								{size(total(items.filter((i) => i.category === key)))}
							</small>
						)}
					</button>
				))}
			</div>
			{error && <p role="alert">{error}</p>}
			{rows && (
				<Rows
					key={category + mode + term}
					items={rows}
					cached={cached}
					busy={busy}
					progress={percent(transfers.find((i) => i.name === busy))}
					install={(name) => change(name, true)}
					remove={(name) => change(name)}
				/>
			)}
			{confirmation && (
				<Confirm
					request={confirmation}
					close={() => confirm(undefined)}
					remove={() =>
						change(confirmation.name, false, confirmation.confirmation)
					}
				/>
			)}
		</>
	);
}
