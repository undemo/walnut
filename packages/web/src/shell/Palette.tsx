import { useState } from "react";
import { useStore } from "zustand";
import { useOutline } from "../outline/model.ts";
import { modes, palettes } from "../settings/preferences.ts";
import { Dialog } from "./Dialog.tsx";
import { commands, label, shortcuts } from "./keys.ts";
import { type Preset, presets } from "./layout.ts";
import { type Studio, useStudio } from "./workspace.ts";

function commandItems(studio: Studio, keys: Record<string, string>) {
	return commands
		.filter(
			(id) =>
				!["palette", "close", "accept", "reject", "original"].includes(id),
		)
		.map((id) => ({
			name: shortcuts[id][0],
			hint: label(id, keys),
			run: () => studio.run(id),
		}));
}
function useItems() {
	const studio = useStudio();
	const state = studio.prefs.state;
	const keys = useStore(state, (s) => s.keys);
	const { items, jump } = useOutline(studio.ws);
	return [
		...commandItems(studio, keys),
		...Object.entries(modes).map(([mode, name]) => ({
			name,
			hint: "模式",
			run: () => state.setState({ mode }),
		})),
		...Object.entries(palettes).map(([palette, name]) => ({
			name,
			hint: "配色",
			run: () => state.setState({ palette }),
		})),
		...Object.entries(presets).map(([id, name]) => ({
			name,
			hint: "布局",
			run: () => studio.layout(id as Preset),
		})),
		{
			name: "重置浮窗位置",
			hint: "Agent",
			run: () => state.setState({ floatBox: null }),
		},
		{ name: "创建里程碑", hint: "历史", run: studio.milestone },
		...items.map((h) => ({
			name: h.title,
			id: h.id,
			hint: "大纲",
			zhTitle: h.zhTitle,
			run: () => jump(h),
		})),
	];
}
export function Palette() {
	const { open } = useStudio();
	const [query, search] = useState("");
	const [current, select] = useState(0);
	const rows = useItems().filter((i) =>
		(i.hint + i.name + ("zhTitle" in i ? (i.zhTitle ?? "") : ""))
			.toLowerCase()
			.includes(query.trim().toLowerCase()),
	);
	const run = (i: number) => {
		open(null);
		rows[i]?.run();
	};
	return (
		<Dialog close={() => open(null)} name="命令面板" style="palette">
			<input
				aria-label="查找命令"
				placeholder="输入命令或章节标题…"
				value={query}
				onChange={(e) => {
					search(e.target.value);
					select(0);
				}}
				onKeyDown={(e) => {
					if (e.nativeEvent.isComposing) return;
					if (e.key === "Enter") {
						e.preventDefault();
						run(current);
					}
					if (rows.length && ["ArrowUp", "ArrowDown"].includes(e.key)) {
						e.preventDefault();
						select(
							(current + (e.key === "ArrowDown" ? 1 : -1) + rows.length) %
								rows.length,
						);
					}
				}}
			/>
			<Results rows={rows} current={current} run={run} />
		</Dialog>
	);
}

function Results({
	rows,
	current,
	run,
}: {
	rows: ReturnType<typeof useItems>;
	current: number;
	run: (index: number) => void;
}) {
	return (
		<div className="results">
			{!rows.length && <p className="empty">没有匹配的命令</p>}
			{rows.map((row, i) => (
				<button
					type="button"
					key={"id" in row ? String(row.id) : row.name + row.hint}
					ref={(el) => {
						if (current === i) el?.scrollIntoView({ block: "nearest" });
					}}
					aria-current={current === i}
					onClick={() => run(i)}
				>
					{row.name}
					<kbd>{row.hint}</kbd>
				</button>
			))}
		</div>
	);
}
