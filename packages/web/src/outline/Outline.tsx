import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { useStudio } from "../shell/workspace.ts";
import { useOutline } from "./model.ts";

const meanings = {
	err: "编译错误",
	pending: "待审提案",
	bilingual: "双语待同步或冲突",
};
type Status = keyof typeof meanings;
function useDots() {
	const { state, ws } = useStudio();
	const doc = useStore(ws.store, (s) => s.active);
	const errors = useStore(state, (s) => s.errors);
	const items = useStore(ws.agent.state, (s) => s.items);
	const data = useStore(ws.bilingual.state, (s) => s.data);
	return (start: number, end: number): Status | undefined => {
		if (!doc) return;
		const inside = (pos: number | undefined) =>
			pos !== undefined && pos >= start && pos < end;
		const text = doc.view.state.doc;
		if (
			errors.some(
				(e) =>
					e.path === doc.path &&
					e.line <= text.lines &&
					inside(text.line(e.line).from),
			)
		)
			return "err";
		if (
			items.some(
				(i) =>
					i.patch.status === "proposed" &&
					i.patch.anchor.path === doc.path &&
					inside(i.location?.range.from),
			)
		)
			return "pending";
		if (
			data?.path === doc.path &&
			data.entries.some(
				(e) =>
					inside(e.en?.range.from) &&
					["pending", "conflict", "zh-stale"].includes(e.status),
			)
		)
			return "bilingual";
	};
}
export function Outline() {
	const { ws } = useStudio();
	const outline = useOutline(ws);
	const { items, dual } = outline;
	const [zh, toggleZh] = useState(true);
	return (
		<div className="outline">
			<div className="subhead">
				论文大纲
				{dual && (
					<button
						type="button"
						aria-label="切换大纲语言"
						onClick={() => toggleZh(!zh)}
					>
						{zh ? "中" : "英"}
					</button>
				)}
			</div>
			{items.length === 0 && <p className="empty">当前文件暂无标题</p>}
			{<Rows {...outline} zh={dual && zh} />}
		</div>
	);
}

function Rows({
	items,
	jump,
	chinese,
	zh,
}: ReturnType<typeof useOutline> & { zh: boolean }) {
	const { ws } = useStudio();
	const dot = useDots();
	const [collapsed, toggle] = useState<string[]>([]);
	const cursor = useStore(ws.store, (s) => s.cursor);
	const current = items.findLast((h) => h.range.from <= cursor)?.id;

	const levels = [...new Set(items.map((i) => i.level))].sort((a, b) => a - b);
	let hidden = Infinity;
	return items.map((item, i) => {
		const { id, level, title } = item;
		if (level > hidden) return null;
		const folded = collapsed.includes(id);
		hidden = folded ? level : Infinity;
		return (
			<Row
				key={id}
				folded={folded}
				branch={(items[i + 1]?.level ?? -1) > level}
				title={title}
				translated={zh ? chinese(item)?.title : undefined}
				status={dot(item.range.from, items[i + 1]?.range.from ?? Infinity)}
				depth={levels.indexOf(level)}
				current={current === id}
				flip={() =>
					toggle(
						folded ? collapsed.filter((c) => c !== id) : [...collapsed, id],
					)
				}
				jump={() => jump(item)}
			/>
		);
	});
}
type RowProps = {
	folded: boolean;
	branch: boolean;
	title: string;
	translated: string | undefined;
	status: Status | undefined;
	depth: number;
	current: boolean;
	flip: () => void;
	jump: () => void;
};
function Row(props: RowProps) {
	const { status, folded, branch, title, depth, current, flip, jump } = props;
	const ref = useRef<HTMLButtonElement>(null);
	useEffect(() => {
		if (current) ref.current?.scrollIntoView({ block: "nearest" });
	}, [current]);
	return (
		<div className="outline-row" style={{ paddingLeft: depth * 12 }}>
			{branch ? (
				<button
					type="button"
					aria-label={folded ? "展开" : "收起"}
					onClick={flip}
				>
					{folded ? "›" : "⌄"}
				</button>
			) : (
				<span />
			)}
			<button
				type="button"
				ref={ref}
				aria-current={current}
				onClick={jump}
				title={title}
			>
				<span className="heading-text">{props.translated || title}</span>
				{status && (
					<i
						className="outline-dot"
						title={meanings[status]}
						style={{ background: `var(--dot-${status})` }}
					/>
				)}
			</button>
		</div>
	);
}
