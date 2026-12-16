import { type Diagnostic, TexClient, type TexState } from "@leaf/protocol";
import { memo, useEffect, useState } from "react";
import { useStore } from "zustand";
import { percent, size, total } from "../tex.ts";
import { useStudio } from "./workspace.ts";
import "./tex.css";

type Issue = NonNullable<TexState["issue"]>;
function content({ kind, font, items, label, category }: Issue) {
	const name = label + (items.length > 1 ? ` 等 ${items.length} 项` : "");
	const info = `${name} · ${size(total(items))}`;
	switch (kind) {
		case "commercial":
			return [`缺少商业字体 ${font}`, "系统未安装，需选择替代字体", "去选择"];
		case "large":
			return [`需要安装${category}`, info, "去安装"];
		case "offline":
			return [`离线，无法下载${category}`, `缺少 ${info}`, "去查看"];
		case "failed":
			return [`${category}下载失败`, info, "去重试"];
		case "damaged":
			return [`${category}校验失败`, info, "去重试"];
	}
}
export function TexNotice() {
	const studio = useStudio(),
		{ ws } = studio;
	const issue = useStore(ws.tex, (s) => s.issue);
	const [dismissed, dismiss] = useState<string>();
	const inSettings = useStore(studio.state, (s) => s.overlay === "resources");
	useEffect(() => {
		if (!issue || issue.kind !== "offline" || issue.installing) return;
		const online = () =>
			void ws.rpc
				.call("tex.decide", { id: issue.id, choice: "retry" })
				.catch(ws.fault);
		window.addEventListener("online", online);
		return () => window.removeEventListener("online", online);
	}, [issue, ws]);
	if (!issue || dismissed === issue.id || inSettings || issue.installing)
		return null;
	const [title, detail, cta] = content(issue);
	return (
		<aside
			className="tex-notice"
			key={issue.id}
			data-kind={issue.kind}
			aria-live="polite"
		>
			<button
				type="button"
				className="tex-action"
				onClick={() => {
					dismiss(issue.id);
					studio.open("resources");
				}}
			>
				<span className="tex-icon" aria-hidden="true">
					{issue.kind === "offline" ? (
						<svg
							viewBox="0 0 24 24"
							width="16"
							height="16"
							fill="none"
							stroke="currentColor"
							strokeWidth="1.8"
							strokeLinecap="round"
							aria-hidden="true"
						>
							<path d="M2 2 22 22M8.5 16.5a5 5 0 0 1 7 0M5 13a10 10 0 0 1 5-2.7M19 13l-2-1.5M2 9l4-2.7M10 5a15 15 0 0 1 12 4M12 20h.01" />
						</svg>
					) : issue.category.includes("字体") ? (
						"字"
					) : (
						"TeX"
					)}
				</span>
				<span>
					<strong>{title}</strong>
					<small>{detail}</small>
				</span>
				<span className="tex-cta">{cta} ›</span>
			</button>
			<button
				type="button"
				className="tex-dismiss"
				aria-label="收起资源通知"
				onClick={() => dismiss(issue.id)}
			>
				×
			</button>
		</aside>
	);
}

export function Hint({ diagnostic }: { diagnostic: Diagnostic }) {
	const { ws } = useStudio();
	const [busy, set] = useState(false);
	const hint = useStore(ws.tex, (s) =>
		(ws.rpc.translated ? s.translationHints : s.hints)?.find(
			(h) => ws.store.getState().frame?.diagnostics[h.index] === diagnostic,
		),
	);
	if (!hint) return null;
	return (
		<button
			className="tex-hint"
			type="button"
			disabled={busy}
			onClick={() => {
				set(true);
				void new TexClient(ws.rpc.address)
					.install(hint.name)
					.catch(ws.fault)
					.finally(() => set(false));
			}}
		>
			{busy ? "正在安装…" : `安装 ${hint.name}（${size(hint.bytes)}）`}
		</button>
	);
}

export const Prefetch = memo(function Prefetch() {
	const items = useStore(useStudio().ws.tex, (s) => s.prefetch);
	if (!items.length) return null;
	const done = items.filter((i) => i.received >= i.bytes).length;
	const bytes = total(items);
	const received = items.reduce((sum, item) => sum + item.received, 0);
	return (
		<details name="footer" className="tex-prefetch">
			<summary>
				下载模板资源 {done}/{items.length} · {size(bytes)}
				<progress max={bytes} value={received} />
			</summary>
			<div className="drawer">
				<h3>
					模板资源{" "}
					<small>
						{done}/{items.length}
					</small>
				</h3>
				{items.map((item) => {
					const p = percent(item);
					return (
						<div key={item.name}>
							<span>{p === 100 ? "✓" : p ? "↓" : "○"}</span>
							<code>
								{item.name}
								{p > 0 && p < 100 && <progress max={100} value={p} />}
							</code>
							<span>{p > 0 && p < 100 ? `${p}%` : size(item.bytes)}</span>
						</div>
					);
				})}
			</div>
		</details>
	);
});
