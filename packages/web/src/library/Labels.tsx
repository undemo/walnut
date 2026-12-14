import {
	type LabelChange,
	type LibraryLabel,
	type LibraryProject,
	type TagColor,
	tagColor,
} from "@leaf/protocol";
import { useRef, useState } from "react";

const colors: Record<TagColor, string> = {
	red: "红",
	orange: "橙",
	yellow: "黄",
	green: "绿",
	blue: "蓝",
	purple: "紫",
};
type Props = {
	labels: LibraryLabel[];
	projects: LibraryProject[];
	change: (change: LabelChange) => Promise<void>;
	filter: string;
	choose: (id: string) => void;
};
type Draft = { id?: string; name: string; color: LibraryLabel["color"] };

export function Dot({ color }: { color: string }) {
	return (
		<i
			data-color={color}
			style={color.startsWith("#") ? { background: color } : undefined}
		/>
	);
}
function focus(node: HTMLInputElement | null) {
	node?.focus();
	node?.select();
}
export function LabelRows({ labels, projects, change, filter, choose }: Props) {
	const [draft, edit] = useState<Draft>();
	const [palette, open] = useState<string>();
	const [confirm, ask] = useState(false);
	const [error, warn] = useState("");
	const pending = useRef(false);
	function reset() {
		edit(undefined);
		open(undefined);
		ask(false);
		warn("");
	}
	async function submit(update: LabelChange) {
		if (pending.current) return;
		pending.current = true;
		try {
			await change(update);
			reset();
		} catch (e) {
			warn(e instanceof Error ? e.message : String(e));
		} finally {
			pending.current = false;
		}
	}
	function save(item: Draft) {
		const name = item.name.trim();
		if (!name) {
			if (item.id) warn("请输入标签名");
			else reset();
			return;
		}
		void submit({ ...item, kind: "save", name });
	}
	function pick(item: Draft, color: string, target: HTMLElement) {
		const next = { ...item, color };
		if (!draft) return save(next);
		edit(next);
		target.closest("fieldset")?.querySelector("input")?.focus();
		open(undefined);
	}
	function swatches(item: Draft) {
		const count = projects.filter(
			(p) => item.id && p.tags.includes(item.id),
		).length;
		return (
			<div className="swatches-inline">
				{tagColor.options.map((color) => (
					<button
						key={color}
						type="button"
						aria-label={`${colors[color]}色`}
						aria-pressed={item.color === color}
						onClick={(event) => pick(item, color, event.currentTarget)}
					>
						<Dot color={color} />
					</button>
				))}
				<input
					type="color"
					aria-label="自定义标签颜色"
					title="自定义标签颜色"
					defaultValue={item.color.startsWith("#") ? item.color : "#2f7bd8"}
					ref={(node) => {
						if (node) node.onchange = () => pick(item, node.value, node);
					}}
				/>
				{item.id && (
					<button
						type="button"
						className="remove-label"
						onClick={() => {
							if (!confirm) {
								ask(true);
								return;
							}
							if (item.id) void submit({ kind: "delete", id: item.id });
						}}
					>
						{confirm ? `确认删除 · ${count} 个项目解除关联` : "删除标签"}
					</button>
				)}
			</div>
		);
	}
	function row(item: Draft, editing: boolean) {
		const { id, name, color } = item;
		const key = id ?? "new";
		const active = palette === key;
		return (
			<fieldset
				key={key}
				className="label-line"
				onBlur={(e) => {
					if (e.currentTarget.contains(e.relatedTarget)) return;
					if (editing) save(item);
					else if (active) reset();
				}}
				onKeyDown={(e) => {
					if (e.key === "Escape" && !e.nativeEvent.isComposing) {
						e.preventDefault();
						reset();
					}
				}}
			>
				<div className="filter-row">
					<button
						className="color-dot"
						type="button"
						aria-label={`更改颜色 · ${name || "新标签"}`}
						aria-expanded={active}
						onClick={() => {
							ask(false);
							open(active ? undefined : key);
						}}
					>
						<Dot color={color} />
					</button>
					{editing ? (
						<input
							ref={focus}
							aria-label="标签名称"
							placeholder="标签名称"
							value={name}
							maxLength={24}
							onChange={(e) => {
								warn("");
								edit({ ...item, name: e.target.value });
							}}
							onKeyDown={(e) => {
								if (e.key === "Enter" && !e.nativeEvent.isComposing) {
									e.preventDefault();
									save(item);
								}
							}}
						/>
					) : (
						<>
							<button
								type="button"
								aria-pressed={id === filter}
								onDoubleClick={() => edit(item)}
								onClick={() => choose(filter === id ? "all" : key)}
							>
								{name}
							</button>
							<button
								type="button"
								className="rename"
								title={`重命名 · ${name}`}
								onClick={() => edit(item)}
							>
								✎
							</button>
						</>
					)}
				</div>
				{active && swatches(item)}
				{(editing || active) && error && <small role="alert">{error}</small>}
			</fieldset>
		);
	}
	return (
		<>
			<h2>
				颜色标签
				<button
					type="button"
					aria-label="新增标签"
					onClick={() => {
						reset();
						edit({ name: "", color: "blue" });
					}}
				>
					＋
				</button>
			</h2>
			{draft && !draft.id && row(draft, true)}
			{labels.map((item) =>
				draft?.id === item.id ? row(draft, true) : row(item, false),
			)}
		</>
	);
}
