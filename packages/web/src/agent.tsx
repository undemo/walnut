import { useRef } from "react";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { removeImage } from "./agent-images.ts";
import { Conversation } from "./agent-messages.tsx";
import { AgentStatus, useChoice } from "./agent-status.tsx";
import type { AgentView, Choice } from "./agent-view.ts";
import { drop } from "./file-actions.ts";
import "./agent.css";
type Props = { agent: AgentView };
function Sessions({ agent }: Props) {
	const sessions = useStore(agent.state, (s) => s.sessions);
	const id = useStore(agent.state, (s) => s.id);
	return (
		<select
			aria-label="会话"
			value={id ?? ""}
			onChange={(e) => {
				const item = sessions[e.target.selectedIndex];
				if (item) agent.select(item.id);
			}}
		>
			{!sessions.length && <option value="">尚无会话</option>}
			{sessions.map((s, i) => (
				<option value={s.id} key={s.id}>
					{s.running ? "生成中 · " : ""}会话 {sessions.length - i} ·{" "}
					{s.model.id} · {new Date(s.createdAt).toLocaleTimeString()}
				</option>
			))}
		</select>
	);
}

function Attachments({ agent }: Props) {
	const { cards, error, busy } = useStore(agent.selections.state);
	return (
		<div className="attachments">
			{cards.map((card, i) => (
				<blockquote key={card.key}>
					<button
						type="button"
						aria-label={`移除${card.file ? "文件" : "选区"} ${i + 1}`}
						onClick={() => agent.selections.remove([card])}
					>
						×
					</button>
					<small>
						{card.fixed ? "已固定" : "当前选区"} · {card.label}
					</small>
					{card.summary}
				</blockquote>
			))}
			{busy && <small>正在定位选区…</small>}
			{error && <small role="alert">{error}</small>}
		</div>
	);
}

function Input({
	agent,
	running,
	disabled,
}: Props & { running: boolean; disabled: boolean }) {
	const draft = useStore(agent.state, (s) => s.draft);
	const images = useStore(agent.state, (s) => s.images);
	const mirror = useRef<HTMLDivElement>(null);
	const busy = useStore(agent.state, (s) => s.busy);
	return (
		<>
			<div className="chat-input">
				{images.length > 0 && (
					<div aria-hidden="true" className="image-tags" ref={mirror}>
						{draft
							.split(/(图片 #\d+)/)
							.map((part, i) =>
								i % 2 ? <span key={part}>{part}</span> : part,
							)}
						{"\n"}
					</div>
				)}
				<textarea
					readOnly={busy}
					onPaste={(e) => {
						const files = Array.from(e.clipboardData.files).filter((f) =>
							f.type.startsWith("image/"),
						);
						if (!files.length) return;
						e.preventDefault();
						if (!busy) void agent.addImages(files, e.currentTarget);
					}}
					onScroll={(e) => {
						if (mirror.current)
							mirror.current.scrollTop = e.currentTarget.scrollTop;
					}}
					aria-label="给 Agent 的消息"
					rows={3}
					placeholder="输入问题或修改要求"
					value={draft}
					maxLength={4096}
					onChange={(e) => agent.state.setState({ draft: e.target.value })}
					onKeyDown={(e) => {
						if (
							e.key === "Enter" &&
							!e.shiftKey &&
							!e.nativeEvent.isComposing
						) {
							e.preventDefault();
							if (!running) e.currentTarget.form?.requestSubmit();
						}
					}}
				/>
			</div>
			<div className="actions">
				{running && <small>正在生成…</small>}
				{running ? (
					<button type="button" onClick={() => agent.stop()}>
						停止
					</button>
				) : (
					<button className="primary" type="submit" disabled={disabled}>
						发送
					</button>
				)}
			</div>
		</>
	);
}
function Bulk({ agent }: Props) {
	const busy = useStore(agent.state, (s) => s.busy);
	const count = useStore(
		agent.state,
		(s) => s.items.filter((i) => i.patch.status === "proposed").length,
	);
	return (
		<>
			{count > 1 && (
				<button
					type="button"
					className="accept-all"
					disabled={busy}
					onClick={() => agent.review("acceptAll")}
				>
					全部接受（{count}）
				</button>
			)}
		</>
	);
}
function Missing({ hasModels }: { hasModels: boolean }) {
	return (
		<small>
			{hasModels
				? "当前模型不可用，请在下方切换。"
				: "请在设置 → Agent 登录账号。"}
		</small>
	);
}
function Compose({ agent, choice }: Props & { choice: Choice | undefined }) {
	const { draft, images, processing, models, session, busy, loading, error } =
		useStore(
			agent.state,
			useShallow((s) => ({
				draft: s.draft,
				images: s.images,
				processing: s.processing,
				models: s.models,
				session: s.sessions.find((v) => v.id === s.id),
				busy: s.busy,
				loading: s.loading,
				error: s.error,
			})),
		);

	const pending = useStore(agent.selections.state, (s) => s.busy);
	const unsupported = images.length > 0 && choice?.model.image === false;
	const disabled =
		processing ||
		unsupported ||
		pending ||
		busy ||
		loading ||
		!choice ||
		!draft.trim();
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				if (!disabled && choice) agent.send(choice);
			}}
		>
			<Bulk agent={agent} />
			<Attachments agent={agent} />
			{error && <p role="alert">{error}</p>}
			{!choice && !loading && <Missing hasModels={!!models.length} />}
			{images.length > 0 && (
				<div className="chat-images">
					{images.map(({ key, thumbnail }, i) => (
						<div key={key}>
							<img
								src={`data:image/jpeg;base64,${thumbnail}`}
								alt={`图片 #${i + 1}`}
							/>
							<span>#{i + 1}</span>
							<button
								type="button"
								disabled={busy}
								aria-label={`移除图片 #${i + 1}`}
								onClick={() =>
									agent.state.setState(removeImage(draft, images, i))
								}
							>
								×
							</button>
						</div>
					))}
				</div>
			)}
			{unsupported && (
				<small role="alert">当前模型不支持图片，请切换模型</small>
			)}
			<Input agent={agent} running={!!session?.running} disabled={disabled} />
		</form>
	);
}

export function AgentPanel({ agent }: Props) {
	const choice = useChoice(agent);
	const id = useStore(agent.state, (s) => s.id);
	const busy = useStore(agent.state, (s) => s.busy || s.loading);

	return (
		<div
			className="agent"
			{...drop(agent.ws, { agent: true })}
			onDropCapture={(e) => {
				const files = Array.from(e.dataTransfer.files).filter((f) =>
					f.type.startsWith("image/"),
				);
				if (!files.length) return;
				e.preventDefault();
				e.stopPropagation();
				const input = e.currentTarget.querySelector("textarea");
				if (input && !busy) void agent.addImages(files, input);
			}}
		>
			<div className="session-tools">
				<Sessions agent={agent} />
				<button
					type="button"
					disabled={busy || !choice}
					onClick={() => choice && agent.newSession(choice)}
				>
					新建会话
				</button>
			</div>
			<Conversation key={id} agent={agent} />
			<Compose agent={agent} choice={choice} />
			<AgentStatus agent={agent} choice={choice} />
		</div>
	);
}
