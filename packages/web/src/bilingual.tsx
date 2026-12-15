import type { AlignmentEntry } from "@leaf/protocol";

import { useState } from "react";
import { useStore } from "zustand";
import { label } from "./bilingual-editor.ts";
import type { BilingualView } from "./bilingual-view.ts";
import { TextDiff } from "./history-diff.tsx";
import { useStudio } from "./shell/workspace.ts";
import "./bilingual.css";
type Props = { ui: BilingualView };

export function Progress({ ui }: Props) {
	const studio = useStudio();
	const { progress, data, error } = useStore(ui.state);
	if (error) return <p role="alert">{error}</p>;
	if (!data) return null;
	if (!data.available)
		return (
			<div className="bilingual">
				未配置翻译模型{" "}
				<button type="button" onClick={() => studio.open("models")}>
					去设置
				</button>
			</div>
		);
	if (
		!progress ||
		(progress.state === "completed" && !progress.failed && !progress.skipped)
	)
		return null;
	return (
		<div className="bilingual init-progress" data-state={progress.state}>
			{progress.state === "running"
				? "翻译中"
				: progress.state === "cancelled"
					? "已取消"
					: "部分未译"}{" "}
			· {progress.accepted}/{progress.total}{" "}
			{progress.state === "running" && (
				<button
					type="button"
					onClick={() =>
						ui.run(() =>
							ui.rpc.call("bilingual.cancel", { runId: progress.runId }),
						)
					}
				>
					取消
				</button>
			)}
		</div>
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
	history_disabled: "历史不可用",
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
				待审阅 · {p.anchor.path.startsWith(".") ? "译稿" : "原稿"}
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
	const { data, shown, current } = useStore(ui.state);
	const [open, setOpen] = useState<boolean>();
	if (!shown || !data?.shadow) return null;
	const row =
		data?.entries.find((e) => e.zh?.id === current || e.en?.id === current) ??
		data?.entries[0];
	const others = data?.entries.filter(
		(e) => e !== row && (e.activity === "review" || e.activity === "failed"),
	);
	return (
		<details
			className="bilingual"
			open={open ?? false}
			onToggle={(e) => setOpen(e.currentTarget.open)}
		>
			<summary>{row && label(row, data.available)}</summary>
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
		</details>
	);
}
