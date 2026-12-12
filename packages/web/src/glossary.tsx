import type { Result, Term } from "@leaf/protocol";
import { useEffect, useState } from "react";
import type { BilingualView } from "./bilingual-view.ts";

type Table = Result<"bilingual.glossary.get">;
function TermFields({ term, remove }: { term: Term; remove: () => void }) {
	return (
		<fieldset>
			{(["zh", "en", "note"] as const).map((name) => {
				const label = { zh: "中文术语", en: "英文译法", note: "备注" }[name];
				return (
					<input
						key={name}
						name={name}
						aria-label={label}
						placeholder={label}
						defaultValue={term[name]}
						required={name !== "note"}
					/>
				);
			})}
			<button type="button" onClick={remove}>
				移除
			</button>
		</fieldset>
	);
}
function row(value: Term) {
	return { id: crypto.randomUUID(), value };
}
function readTerms(element: HTMLFormElement, rows: ReturnType<typeof row>[]) {
	const form = new FormData(element);
	return rows.map((_, i) => ({
		zh: String(form.getAll("zh")[i]),
		en: String(form.getAll("en")[i]),
		note: String(form.getAll("note")[i]),
	}));
}
function Editor({ table, ui }: { table: Table; ui: BilingualView }) {
	const [rows, set] = useState(() => table.entries.map(row));
	const change = (next: typeof rows) => {
		set(next);
		ui.state.setState({ error: "" });
	};
	return (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				const entries = readTerms(e.currentTarget, rows);
				void ui.run(() =>
					ui.rpc.call("bilingual.glossary.set", {
						entries,
						version: table.version,
					}),
				);
			}}
		>
			{rows.map(({ id, value }) => (
				<TermFields
					key={id}
					term={value}
					remove={() => change(rows.filter((r) => r.id !== id))}
				/>
			))}
			<div className="actions">
				<button
					type="button"
					onClick={() => change([...rows, row({ zh: "", en: "" })])}
				>
					添加术语
				</button>
				<button type="submit">保存术语</button>
			</div>
			<small>仅影响后续翻译</small>
		</form>
	);
}
export function Glossary({ ui }: { ui: BilingualView }) {
	const [table, set] = useState<Table>();
	const [saved, confirm] = useState(false);
	useEffect(
		() =>
			ui.rpc.on("bilingual.glossary.changed", (next) => {
				set(next);
				confirm(true);
			}),
		[ui],
	);
	return (
		<details
			onInput={() => confirm(false)}
			onToggle={(e) => {
				if (e.currentTarget.open)
					void ui.run(async () =>
						set(await ui.rpc.call("bilingual.glossary.get", {})),
					);
				confirm(false);
			}}
		>
			<summary>术语表 {saved ? "· 已保存" : ""}</summary>
			{table && <Editor key={table.version} table={table} ui={ui} />}
		</details>
	);
}
