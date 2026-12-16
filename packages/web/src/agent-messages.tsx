import type {
	AgentEvent,
	Patch,
	PatchView,
	Question,
	Run,
} from "@leaf/protocol";
import { memo, useLayoutEffect, useRef } from "react";
import { useStore } from "zustand";
import { ProjectContext } from "./agent-links.tsx";
import type { AgentView } from "./agent-view.ts";
import { readProposal } from "./editor/Trial.tsx";
import { TextDiff } from "./history-diff.tsx";
import { Markdown } from "./markdown.tsx";
import { useStudio } from "./shell/workspace.ts";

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

function Controls({ agent, item }: Props & { item: PatchView }) {
	const studio = useStudio();
	const busy = useStore(agent.state, (s) => s.busy);
	if (item.location)
		return (
			<button
				type="button"
				disabled={busy}
				className="primary"
				onClick={() => void readProposal(studio, item).catch(agent.ws.fault)}
			>
				原位试读
			</button>
		);
	return (
		<>
			<button
				type="button"
				disabled={busy}
				onClick={() => agent.review("reject", item.patch.id)}
			>
				拒绝
			</button>
			<button
				type="button"
				disabled={busy}
				onClick={() => agent.review("accept", item.patch.id)}
			>
				尝试接受
			</button>
		</>
	);
}
function Change({ patch }: { patch: Patch }) {
	return (
		<details>
			<summary>修改对照</summary>
			<TextDiff
				labels={["原文", "建议"]}
				before={patch.before}
				after={patch.after}
			/>
			{patch.origin === "agent" && patch.zh && (
				<TextDiff
					labels={["译稿原文", "译稿建议"]}
					before={patch.zh.before}
					after={patch.zh.after}
				/>
			)}
		</details>
	);
}
function PatchCard({ agent, id }: Props & { id: Patch["id"] }) {
	const item = useStore(agent.state, (s) =>
		s.items.find((i) => i.patch.id === id),
	);

	if (!item) return null;
	const { patch } = item;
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
				{patch.status === "proposed" ? (
					<Controls agent={agent} item={item} />
				) : (
					<strong>{status[patch.status]}</strong>
				)}
			</div>
			{(!item.location || patch.status !== "proposed") && (
				<Change patch={patch} />
			)}
			{patch.rationale && <small>{patch.rationale}</small>}
			{patch.status === "conflicted" && (
				<small>{reasons[patch.reason]}，未写入。请重新选择后提问。</small>
			)}
		</article>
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
function Prompt({ agent, question }: Props & { question: Question }) {
	const sessionId = useStore(agent.state, (s) => s.id);
	return (
		<div className="question">
			{sessionId && question.images && (
				<div className="chat-images">
					{question.images.map(({ id, thumbnail }, i) => (
						<button
							type="button"
							key={id}
							onClick={() =>
								agent.ws.openChatImage(sessionId, id, `图片 #${i + 1}`)
							}
						>
							<img
								src={`data:image/jpeg;base64,${thumbnail}`}
								alt={`图片 #${i + 1}`}
							/>
							<span>#{i + 1}</span>
						</button>
					))}
				</div>
			)}
			{question.files?.map((f) => (
				<blockquote key={f.path}>{f.path}</blockquote>
			))}
			{question.anchors.map((a, i) => (
				<blockquote key={`${a.blockId}-${i}`}>
					{a.zh?.quote || a.quote || a.path}
				</blockquote>
			))}
			{question.text}
		</div>
	);
}
function Message({
	agent,
	event: e,
	run,
}: Props & { event: AgentEvent; run: Run }) {
	switch (e.type) {
		case "start":
			return <Prompt agent={agent} question={e.question} />;
		case "text":
			return <Markdown source={e.delta} />;
		case "tool-start": {
			const calls = run.events.filter((c) => c.type === "tool-start");
			return calls[0] === e ? (
				<details className="tool-log">
					<summary>工具调用 · {calls.length}</summary>
					{calls.map((c) => (
						<Call key={c.callId} e={c} run={run} />
					))}
				</details>
			) : null;
		}
		case "tool-end":
			return null;
		case "patch":
			return <PatchCard agent={agent} id={e.patchId} />;
		case "error":
			return <p role="alert">{e.message}</p>;
		case "end":
			return e.reason === "aborted" ? <small>已停止生成</small> : null;
	}
}

const Exchange = memo(function Exchange({ agent, run }: Props & { run: Run }) {
	return (
		<ProjectContext value={agent.ws}>
			<div className="exchange" aria-busy={run.events.at(-1)?.type !== "end"}>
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
			{loading && <small>正在读取会话…</small>}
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
