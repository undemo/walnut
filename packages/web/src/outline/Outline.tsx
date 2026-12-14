import { useEffect, useRef, useState } from "react";
import { useStore } from "zustand";
import { useStudio } from "../shell/workspace.ts";
import { type Heading, useOutline } from "./model.ts";

const meanings = {
	err: "编译错误",
	pending: "待审提案",
	bilingual: "双语待同步或冲突",
};
type Status = keyof typeof meanings;
function useDots() {
	const { state, ws } = useStudio();
	const errors = useStore(state, (s) => s.errors);
	const items = useStore(ws.agent.state, (s) => s.items);
	return (heading: Heading, next?: Heading): Status | undefined => {
		const { path, line, range } = heading;
		if (
			errors.some(
				(e) =>
					e.path === path &&
					e.line >= line &&
					e.line < (next?.line ?? Infinity),
			)
		)
			return "err";
		if (
			items.some(
				({ patch, location }) =>
					patch.status === "proposed" &&
					patch.anchor.path === path &&
					location &&
					location.range.from >= range.from &&
					location.range.from < (next?.range.from ?? Infinity),
			)
		)
			return "pending";
		if (heading.pending) return "bilingual";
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
			{items.length === 0 && <p className="empty">论文暂无标题</p>}
			<Rows {...outline} zh={dual && zh} />
		</div>
	);
}

function Rows({
	items,
	jump,
	zh,
}: ReturnType<typeof useOutline> & { zh: boolean }) {
	const { ws } = useStudio();
	const dot = useDots();
	const [collapsed, toggle] = useState<string[]>([]);
	const cursor = useStore(ws.store, (s) => s.cursor);
	const path = useStore(ws.store, (s) => s.active?.path);
	const current = items.findLast(
		(h) => h.path === path && h.range.from <= cursor,
	)?.id;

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
				translated={zh ? item.zhTitle : undefined}
				status={dot(
					item,
					items.find(
						(h) => h.path === item.path && h.range.from > item.range.from,
					),
				)}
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
