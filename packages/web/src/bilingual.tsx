import { type AlignmentEntry, texPath } from "@leaf/protocol";

import { useState } from "react";
import { useStore } from "zustand";
import { label } from "./bilingual-editor.ts";
import type { BilingualView } from "./bilingual-view.ts";
import { Glossary } from "./glossary.tsx";
import { TextDiff } from "./history-diff.tsx";
import "./bilingual.css";
type Props = { ui: BilingualView };

function Draft({ ui }: Props) {
	return (
		<details>
			<summary>中译英</summary>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					const form = new FormData(e.currentTarget);
					const path = texPath.safeParse(form.get("path"));
					if (!path.success) return ui.fail("请输入有效的 .tex 相对路径");
					void ui.init({
						direction: "zh-to-en",
						drafts: [{ path: path.data, text: String(form.get("text")) }],
					});
				}}
			>
				<input
					aria-label="目标路径"
					name="path"
					required
					defaultValue="draft.tex"
				/>
				<textarea
					name="text"
					aria-label="中文草稿"
					required
					rows={6}
					placeholder="粘贴中文 LaTeX 草稿"
				/>
				<button type="submit">导入草稿</button>
			</form>
		</details>
	);
}
function Progress({ ui }: Props) {
	const progress = useStore(ui.state, (s) => s.progress);
	if (progress?.state === "completed" && !progress.total)
		return <div className="init-progress">没有待初始化的段落</div>;
	return (
		<>
			{" "}
			{progress && (
				<div className="init-progress" data-state={progress.state}>
					{
						{
							running: "翻译中",
							completed: progress.failed ? "有段落未译" : "已完成",
							cancelled: "已取消",
						}[progress.state]
					}{" "}
					· {progress.accepted}/{progress.total}
					{progress.failed > 0 && <span> · 失败 {progress.failed}</span>}
					{progress.skipped > 0 && <span> · 跳过 {progress.skipped}</span>}
				</div>
			)}
		</>
	);
}
function Init({ ui }: Props) {
	const data = useStore(ui.state, (s) => s.data);
	const progress = useStore(ui.state, (s) => s.progress);
	if (!data) return <p>请选择 .tex 文件</p>;
	const direction = data.direction ?? "en-to-zh";
	const running = progress?.state === "running";
	return (
		<>
			{!data.available && (
				<p className="warning">未配置模型凭据，翻译不可用。可继续编辑。</p>
			)}
			<Progress ui={ui} />
			{running ? (
				<button
					type="button"
					onClick={() =>
						ui.run(() =>
							ui.rpc.call("bilingual.cancel", { runId: progress.runId }),
						)
					}
				>
					取消初始化
				</button>
			) : !data.direction || data.unfinished ? (
				<button
					type="button"
					disabled={!data.available}
					onClick={() => ui.init({ direction })}
				>
					{data.direction ? "续做" : "开始"}
					{direction === "en-to-zh" ? "英译中" : "中译英"}
				</button>
			) : null}
			{!data.direction && data.available && !running && <Draft ui={ui} />}
			{data.direction && !data.shadow && <p>当前文件没有中文配对</p>}
		</>
	);
}

const activity = {
	idle: "",
	translating: "翻译中",
	queued: "已排队",
	review: "待审阅",
	failed: "翻译失败",
};
const kind = { insert: "插入", delete: "删除", split: "拆分", merge: "合并" };
const errors: Record<NonNullable<AlignmentEntry["error"]>, string> = {
	model_unavailable: "未配置模型凭据",
	model_error: "模型调用失败",
	invalid_translation: "译文校验失败",
	block_too_large: "段落过长，请拆分",
	invalid_structure: "TeX 结构不完整，请检查括号和公式后重试",
	version_conflict: "原文已变化",
	history_disabled: "请先启用历史",
	history_unavailable: "历史不可用",
	snapshot_failed: "快照失败",
	bilingual_io: "双语文件读写失败",
};
function reason(row: AlignmentEntry) {
	return row.detail || (row.error && errors[row.error]);
}
function Review({ ui, row }: { ui: BilingualView; row: AlignmentEntry }) {
	const p = row.proposal?.patch;
	if (!p || p.origin !== "translator") return null;
	return (
		<article className="agent-patch">
			<strong>
				待审阅 · {p.anchor.path.startsWith(".") ? "中文" : "英文"}
				{p.structure ? kind[p.structure] : "修改"}
			</strong>
			<TextDiff before={p.before} after={p.after} labels={["原文", "建议"]} />
			<div className="actions">
				<button type="button" onClick={() => ui.review(p.id, false)}>
					拒绝
				</button>
				<button
					type="button"
					className="primary"
					onClick={() => ui.review(p.id, true)}
				>
					接受
				</button>
			</div>
		</article>
	);
}
type Selected = Props & { row: AlignmentEntry; available: boolean };
function Actions({ ui, row, available }: Selected) {
	const { zh, en, pinned } = row;
	const current = useStore(ui.state, (s) => s.current);
	const forward =
		row.status === "zh-stale" && !row.structure
			? false
			: row.error || row.structure
				? row.direction === "zh-to-en"
				: current !== en?.id;
	const input =
		zh && (!en || forward)
			? { zhBlockId: zh.id }
			: en
				? { enBlockId: en.id }
				: null;
	if (!input) return null;

	const translate = () =>
		ui.run(() => ui.rpc.call("bilingual.retranslate", input));
	const pin = () =>
		en &&
		ui.run(() =>
			ui.rpc.call("bilingual.pin", { enBlockId: en.id, pinned: !pinned }),
		);
	return (
		<div className="actions">
			<button type="button" disabled={!available} onClick={translate}>
				{row.error ? "重试" : "重新翻译"}
			</button>
			<small>{forward ? "中译英" : "英译中"}</small>
			{en && zh && (
				<button type="button" onClick={pin}>
					{pinned ? "解锁" : "锁定"}
				</button>
			)}
		</div>
	);
}
function Menu({ ui, row, available }: Selected) {
	const { status, structure } = row;

	return (
		<section className={`block-menu pair-${status}`}>
			<strong>{label(row, available)}</strong>{" "}
			{structure ? kind[structure] : row.mode === "unpaired" ? "缺配对" : ""}{" "}
			{activity[row.activity]}
			{row.error && <p className="warning">{reason(row)}</p>}
			{row.mode === "copy" ? (
				<small> · 仅复制</small>
			) : (
				<Actions ui={ui} row={row} available={available} />
			)}
			<Review ui={ui} row={row} />
		</section>
	);
}
export function BilingualPanel({ ui }: Props) {
	const { data, shown, current, error } = useStore(ui.state);
	const [open, setOpen] = useState<boolean>();
	if (!shown) return null;
	const row =
		data?.entries.find((e) => e.zh?.id === current || e.en?.id === current) ??
		data?.entries[0];
	const others = data?.entries.filter(
		(e) => e !== row && (e.activity === "review" || e.activity === "failed"),
	);
	return (
		<details
			className="bilingual"
			open={open ?? (!!data && (!data.shadow || data.unfinished))}
			onToggle={(e) => setOpen(e.currentTarget.open)}
		>
			<summary>
				双语 ·{" "}
				{row
					? label(row, !!data?.available)
					: !data
						? "载入中"
						: data.direction
							? "未配对"
							: "初始化"}
				　更多
			</summary>
			<Init ui={ui} />
			{error && <p role="alert">{error}</p>}
			{row && <Menu row={row} ui={ui} available={!!data?.available} />}
			{others?.map((e) => (
				<button
					type="button"
					key={e.zh?.id ?? e.en?.id}
					onClick={() => ui.focus(e)}
				>
					{e.error
						? `${ui.position(e)} · ${reason(e)}`
						: `定位${e.structure ? kind[e.structure] : label(e, !!data?.available)} · ${activity[e.activity]}`}
				</button>
			))}
			<Glossary ui={ui} />
		</details>
	);
}
