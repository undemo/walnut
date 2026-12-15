import {
	type ModelThinkingLevel,
	modelThinkingLevel,
	type Quota,
} from "@leaf/protocol";
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import {
	type AgentView,
	type Choice,
	type Model,
	modelKey,
} from "./agent-view.ts";

const levels = {
	off: "关",
	minimal: "最低",
	low: "低",
	medium: "中",
	high: "高",
	xhigh: "很高",
	max: "最高",
};
function choose(
	model: Model | undefined,
	level: ModelThinkingLevel,
): Choice | undefined {
	if (!model) return;
	const thinking = model.thinking.includes(level) ? level : model.thinking[0];
	if (thinking) return { model, thinking };
}
/** Existing sessions keep their own configuration, including unavailable models. */
export function useChoice(agent: AgentView) {
	const models = useStore(agent.state, (s) => s.models);
	const session = useStore(agent.state, (s) =>
		s.sessions.find((v) => v.id === s.id),
	);
	const saved = useStore(agent.ws.prefs.state);
	const key = session ? modelKey(session.model) : saved.model;
	const model = models.find((m) => modelKey(m) === key);
	return choose(
		session ? model : (model ?? models[0]),
		session?.thinking ?? saved.thinking,
	);
}
const compact = new Intl.NumberFormat("en", {
	notation: "compact",
	maximumFractionDigits: 1,
});
function Balance({
	agent,
	provider,
	cost,
}: {
	agent: AgentView;
	provider: string;
	cost: string;
}) {
	const [quota, setQuota] = useState<Quota | null | Error>();
	useEffect(() => {
		const controller = new AbortController();
		agent.ws.rpc
			.call("agent.quota", { provider }, controller.signal)
			.then((r) => setQuota(r.quota))
			.catch((error: Error) => {
				if (!controller.signal.aborted) setQuota(error);
			});
		return () => controller.abort();
	}, [agent, provider]);
	if (quota === undefined) return null;
	if (quota instanceof Error)
		return (
			<span role="alert" title={quota.message}>
				{quota.message}
			</span>
		);
	if (!quota) return <>本会话 ${cost} · 估算</>;
	if (quota.kind === "balance")
		return quota.remaining === null
			? `已用 $${quota.used.toFixed(2)}`
			: `余 $${quota.remaining.toFixed(2)}`;
	return quota.windows.map(({ minutes, usedPercent, resetsAt }, i) => (
		<span
			key={minutes}
			title={`重置时间 ${new Date(resetsAt).toLocaleString()}`}
		>
			{i > 0 && " · "}
			{minutes === 10080 ? "周" : `${minutes / 60}h`} 余 {100 - usedPercent}%
		</span>
	));
}
function Usage({ agent, model }: { agent: AgentView; model: Model }) {
	const { contextWindow: limit, provider } = model;
	const ends = useStore(
		agent.state,
		useShallow((s) =>
			s.runs.map((r) => r.events.at(-1)).filter((e) => e?.type === "end"),
		),
	);
	const last = ends.at(-1);
	const cost = ends.reduce((sum, e) => sum + e.usage.cost, 0).toFixed(2);
	const count = ends.reduce((sum, e) => sum + e.usage.requests, 0);
	const context = last?.context ?? 0;
	const percent = (100 * context) / limit;
	const usage = last?.usage;
	const input = usage ? usage.input + usage.cacheRead + usage.cacheWrite : 0;
	return (
		<>
			<span className="agent-cost">
				<Balance
					key={ends.length}
					agent={agent}
					provider={provider}
					cost={cost}
				/>
			</span>
			<span className="agent-context">
				<svg
					viewBox="0 0 20 20"
					width="19"
					height="19"
					role="img"
					aria-label="上下文用量"
					fill="none"
					strokeWidth="3"
				>
					<title>上下文用量</title>
					<circle cx="10" cy="10" r="8" stroke="var(--seam-ring)" />
					<circle
						cx="10"
						cy="10"
						r="8"
						stroke="var(--accent)"
						pathLength="100"
						strokeDasharray={`${Math.min(percent, 100)} 100`}
						transform="rotate(-90 10 10)"
					/>
				</svg>
				<span role="tooltip">
					上下文 {compact.format(context)} / {compact.format(limit)}（
					{Math.round(percent)}%）
					<br />
					本轮输入 {usage?.input ?? 0} · 输出 {usage?.output ?? 0}（思考{" "}
					{usage?.reasoning ?? 0}）
					<br />
					缓存命中率{" "}
					{input && usage ? Math.round((100 * usage.cacheRead) / input) : 0}%
					<br />
					本会话请求 {count} 次 · ${cost}（估算）
				</span>
			</span>
		</>
	);
}
export function AgentStatus({
	agent,
	choice,
}: {
	agent: AgentView;
	choice: Choice | undefined;
}) {
	const models = useStore(agent.state, (s) => s.models);
	const disabled = useStore(
		agent.state,
		(s) =>
			s.busy || s.loading || s.sessions.some((v) => v.id === s.id && v.running),
	);
	const groups = Map.groupBy(models, (m) => m.account);
	return (
		<div className="agent-status">
			<select
				aria-label="模型"
				disabled={disabled || !models.length}
				value={choice ? modelKey(choice.model) : ""}
				onChange={(e) => {
					const next = choose(
						models.find((m) => modelKey(m) === e.target.value),
						choice?.thinking ?? "off",
					);
					if (next) agent.configure(next);
				}}
			>
				{!choice && (
					<option value="" disabled>
						{models.length ? "请选择模型" : "无可用模型"}
					</option>
				)}
				{Array.from(groups, ([account, items]) => (
					<optgroup key={account} label={account}>
						{items.map((m) => (
							<option value={modelKey(m)} key={m.id}>
								{m.name}
							</option>
						))}
					</optgroup>
				))}
			</select>
			{choice && choice.model.thinking.length > 1 && (
				<select
					aria-label="思考等级"
					disabled={disabled}
					value={choice.thinking}
					onChange={(e) =>
						agent.configure({
							model: choice.model,
							thinking: modelThinkingLevel.parse(e.target.value),
						})
					}
				>
					{choice.model.thinking.map((level) => (
						<option key={level} value={level}>
							思考 {levels[level]}
						</option>
					))}
				</select>
			)}
			{choice && (
				<Usage key={choice.model.provider} agent={agent} model={choice.model} />
			)}
		</div>
	);
}
