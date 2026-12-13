import type { PreviewFrame } from "@leaf/protocol";
import { useState } from "react";
import { useStore } from "zustand";
import { Inspector } from "../inspector.tsx";
import { useStudio } from "./workspace.ts";

function Group({
	label,
	items,
}: {
	label: string;
	items: PreviewFrame["diagnostics"];
}) {
	const { ws } = useStudio();
	if (!items.length) return null;
	return (
		<details name="footer" className={items[0]?.severity}>
			<summary>
				{label} {items.length} 条
			</summary>
			<div className="drawer">
				{items.map((d) => (
					<button
						key={d.path + d.line + d.raw}
						type="button"
						onClick={() => ws.open(d.path, d.line)}
					>
						{d.path}:{d.line} · {d.message}
					</button>
				))}
			</div>
		</details>
	);
}
function Logs() {
	const { ws } = useStudio();
	const log = useStore(ws.store, (s) => s.log);
	return (
		<div className="drawer">
			<details>
				<summary>定位</summary>
				<Inspector workspace={ws} />
			</details>
			<ol>
				{log.map((line, i) => (
					<li key={line + (log.length - i)}>{line}</li>
				))}
			</ol>
		</div>
	);
}
export function Footer() {
	const { ws } = useStudio();
	const errors = useStore(useStudio().state, (s) => s.errors);
	const data = useStore(ws.store, (s) => s.frame?.diagnostics) ?? [];
	const [debug, show] = useState(false);
	const error = useStore(ws.store, (s) => s.error);
	return (
		<footer>
			<Group label="错误" items={errors} />
			<Group
				label="排版提示"
				items={data.filter((d) => d.severity === "warning")}
			/>
			<Group label="信息" items={data.filter((d) => d.severity === "info")} />
			<details name="footer" onToggle={(e) => show(e.currentTarget.open)}>
				<summary>调试</summary>
				{debug && <Logs />}
			</details>
			{error && (
				<div role="alert">
					{error}
					<button
						type="button"
						onClick={() => ws.store.setState({ error: "" })}
					>
						关闭
					</button>
				</div>
			)}
		</footer>
	);
}
