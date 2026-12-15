import {
	type Diagnostic,
	TexClient,
	type TexDecision,
	type TexState,
} from "@leaf/protocol";
import { memo, useState } from "react";
import { useStore } from "zustand";
import { percent, size, total, useDownloads } from "../tex.ts";
import { useStudio } from "./workspace.ts";
import "./tex.css";

type Issue = NonNullable<TexState["issue"]>;
function message({ kind, font, items }: Issue) {
	const name =
		items[0]?.name + (items.length > 1 ? ` 等 ${items.length} 项` : "");
	switch (kind) {
		case "large":
			return `缺少${font ? `字体「${font}」` : name} · ${size(total(items))}`;
		case "commercial":
			return `缺少商业字体「${font}」，无法自动下载`;
		case "offline":
			return `离线，缺少 ${name}`;
		case "damaged":
			return `${name} 校验失败`;
		case "failed":
			return `${name} 下载失败`;
	}
}
function Prompt({ issue }: { issue: Issue }) {
	const { ws } = useStudio();
	const [client] = useState(() => new TexClient(ws.rpc.address));
	const [dismissed, dismiss] = useState(false);
	const [open, toggle] = useState(false);
	const [busy, set] = useState(false);
	const progress = useDownloads(client, busy);
	if (dismissed) return null;
	const { id, kind, items, system } = issue;
	const retry = kind !== "commercial" && kind !== "large";
	const bytes = total(items);
	const received = progress.reduce(
		(sum, p) => sum + (items.some((i) => i.name === p.name) ? p.received : 0),
		0,
	);
	async function decide(choice: TexDecision["choice"]) {
		set(true);
		try {
			await ws.rpc.call("tex.decide", { id, choice });
		} catch (err) {
			ws.fault(err);
		} finally {
			set(false);
		}
	}
	const action =
		kind === "commercial"
			? bytes
				? `开源替代（${size(bytes)}）`
				: "开源替代"
			: retry
				? "重试"
				: "下载";
	return (
		<div className="tex-banner" data-kind={kind}>
			<div>
				<output>
					{busy
						? `正在下载 · ${size(received)} / ${size(bytes)}`
						: message(issue)}
				</output>
				<div className="actions">
					{!busy && (
						<>
							<button
								type="button"
								className={retry ? "tex-soft" : "tex-primary"}
								onClick={() => decide(retry ? "retry" : "download")}
							>
								{action}
							</button>
							{system && (
								<button
									type="button"
									className="tex-soft"
									title={system}
									onClick={() => decide("system")}
								>
									改用系统字体
								</button>
							)}
							{retry && (
								<button
									type="button"
									aria-expanded={open}
									onClick={() => toggle(!open)}
								>
									{open ? "收起 ▴" : "查看 ▾"}
								</button>
							)}
						</>
					)}
					<button type="button" aria-label="忽略" onClick={() => dismiss(true)}>
						×
					</button>
				</div>
			</div>
			{busy ? (
				<progress max={bytes || 1} value={received} />
			) : (
				open && <code>{items.map((i) => i.name).join(" · ")}</code>
			)}
		</div>
	);
}

export const TexBanner = memo(function TexBanner() {
	const issue = useStore(useStudio().ws.tex, (s) => s.issue);
	return issue && <Prompt key={issue.id} issue={issue} />;
});

export function Hint({ diagnostic }: { diagnostic: Diagnostic }) {
	const { ws } = useStudio();
	const [busy, set] = useState(false);
	const hint = useStore(ws.tex, (s) =>
		s.hints.find(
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
