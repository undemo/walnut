import type { AgentEvent, Patch, Run, Usage } from "@leaf/protocol";
import { memo, useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";
import { ProjectContext } from "./agent-links.tsx";
import type { AgentView } from "./agent-view.ts";
import { TextDiff } from "./history-diff.tsx";
import { Markdown } from "./markdown.tsx";

type Props = { agent: AgentView };
const status = {
	proposed: "待审阅",
	accepted: "已接受",
	rejected: "已拒绝",
	conflicted: "冲突",
};
const reasons = {
	anchor_lost: "找不到原文",
	text_changed: "原文已更新",
	overlap: "与已接受的修改重叠",
};

function Controls({ agent, id }: Props & { id: Patch["id"] }) {
	const busy = useStore(agent.state, (s) => s.busy);
	return (
		<div className="actions">
			<button
				type="button"
				disabled={busy}
				onClick={() => agent.review("reject", id)}
			>
				拒绝
			</button>
			<button
				type="button"
				disabled={busy}
				className="primary"
				onClick={() => agent.review("accept", id)}
			>
				接受
			</button>
		</div>
	);
}

function PatchCard({ agent, id }: Props & { id: Patch["id"] }) {
	const patch = useStore(
		agent.state,
		(s) => s.items.find((i) => i.patch.id === id)?.patch,
	);

	if (!patch) return null;
	return (
		<article className="agent-patch" data-status={patch.status}>
			<div className="actions">
				<button
					type="button"
					className="path"
					onClick={() => agent.reveal(patch)}
					title="定位到源码"
				>
					{patch.anchor.path}
				</button>
				<strong>{status[patch.status]}</strong>
			</div>
			<TextDiff
				labels={["原文", "建议"]}
				before={patch.before}
				after={patch.after}
			/>
			{patch.origin === "agent" && patch.zh && (
				<TextDiff
					labels={["中文原文", "中文建议"]}
					before={patch.zh.before}
					after={patch.zh.after}
				/>
			)}
			{patch.rationale && <small>{patch.rationale}</small>}
			{patch.status === "conflicted" && (
				<small>{reasons[patch.reason]}，未写入。请重新选择后提问。</small>
			)}
			{patch.status === "proposed" && <Controls agent={agent} id={id} />}
		</article>
	);
}

function Tokens({ usage: u }: { usage: Usage }) {
	return (
		<small className="usage">
			请求 {u.requests} 次 · 输入 {u.input} · 输出 {u.output} · 缓存命中{" "}
			{u.cacheRead} · 缓存写入 {u.cacheWrite}
		</small>
	);
}
function Call({
	e,
	run,
}: {
	e: Extract<AgentEvent, { type: "tool-start" }>;
	run: Run;
}) {
	const result = run.events.find(
		(r) => r.type === "tool-end" && r.callId === e.callId,
	);
	return (
		<details>
			<summary>
				{e.name} ·{" "}
				{result?.type === "tool-end"
					? result.isError
						? "失败"
						: "完成"
					: run.events.at(-1)?.type === "end"
						? "已停止"
						: "调用中"}
			</summary>
			{result?.type === "tool-end" && <span>{result.summary}</span>}
		</details>
	);
}
function Message({
	agent,
	event: e,
	run,
}: Props & { event: AgentEvent; run: Run }) {
	switch (e.type) {
		case "start":
			return (
				<div className="question">
					{e.question.files?.map((f) => (
						<blockquote key={f.path}>{f.path}</blockquote>
					))}
					{e.question.anchors.map((a, i) => (
						<blockquote key={`${a.blockId}-${i}`}>
							{a.zh?.quote || a.quote || a.path}
						</blockquote>
					))}
					{e.question.text}
				</div>
			);
		case "text":
			return <Markdown source={e.delta} />;
		case "tool-start": {
			return <Call e={e} run={run} />;
		}
		case "tool-end":
			return null;
		case "patch":
			return <PatchCard agent={agent} id={e.patchId} />;
		case "error":
			return <p role="alert">{e.message}</p>;
		case "end":
			return (
				<>
					{e.reason === "aborted" && <small>已停止生成</small>}
					<Tokens usage={e.usage} />
				</>
			);
	}
}

const Exchange = memo(function Exchange({ agent, run }: Props & { run: Run }) {
	return (
		<ProjectContext value={agent.ws}>
			<div className="exchange">
				{run.events.map((event, i) => (
					<Message
						key={`${event.type}-${i}`}
						agent={agent}
						run={run}
						event={event}
					/>
				))}
			</div>
		</ProjectContext>
	);
});

function Hint({ loading }: { loading: boolean }) {
	return (
		<small>
			{loading
				? "正在读取会话…"
				: "可直接提问，也可以从源码或 PDF 发送选区。所有改动需你确认。"}
		</small>
	);
}
function useTranscript(runs: Run[], items: number, loading: boolean) {
	const log = useRef<HTMLDivElement>(null);
	const follow = useRef(true);
	const last = useRef<Run["runId"] | undefined>(undefined);
	useLayoutEffect(() => {
		const id = runs.at(-1)?.runId;
		if (!log.current || loading || (!id && !items)) return;
		if (id !== last.current) follow.current = true;
		last.current = id;
		if (follow.current) log.current.scrollTop = log.current.scrollHeight;
	}, [runs, items, loading]);
	return { log, follow };
}
export function Conversation({ agent }: Props) {
	const runs = useStore(agent.state, (s) => s.runs);
	const loading = useStore(agent.state, (s) => s.loading);
	const items = useStore(agent.state, (s) => s.items);

	const { log, follow } = useTranscript(runs, items.length, loading);
	const shown = new Set(
		runs.flatMap((r) =>
			r.events.flatMap((e) => (e.type === "patch" ? [e.patchId] : [])),
		),
	);
	return (
		<div
			className="transcript"
			ref={log}
			onScroll={(e) => {
				const el = e.currentTarget;
				follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 50;
			}}
		>
			{!runs.length && <Hint loading={loading} />}
			{runs.map((run) => (
				<Exchange key={run.runId} run={run} agent={agent} />
			))}
			{items
				.filter((i) => !shown.has(i.patch.id))
				.map((i) => (
					<PatchCard key={i.patch.id} agent={agent} id={i.patch.id} />
				))}
		</div>
	);
}
