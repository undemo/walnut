import { hoverTooltip } from "@codemirror/view";
import { formulaHtml } from "../math.ts";
import { formulas } from "../math-ranges.ts";
import type { WorkspaceView } from "../store.ts";

const pattern =
	/\\(ref|eqref|cite|includegraphics)\*?(?:\[[^\]]*\])*\{([^}]+)\}/g;
function reference(text: string, key: string, el: HTMLElement) {
	const label = `\\label{${key}}`;
	const formula = formulas(text).find((f) => f.tex.includes(label));
	if (formula) el.innerHTML = formulaHtml(formula);
	else {
		const line = text.split("\n").find((v) => v.includes(label));
		if (line) el.textContent = line.replace(label, "").trim();
	}
}
function entry(text: string, key: string) {
	for (const m of text.matchAll(
		/\\bibitem(?:\[[^\]]*\])?\{([^}]+)\}([\s\S]*?)(?=\\bibitem|\\end\{thebibliography\}|$)/g,
	))
		if (m[1] === key) return m[2]?.trim();
	for (const m of text.matchAll(
		/@\w+\s*\{\s*([^,\s]+),([\s\S]*?)(?=\n\s*@|$)/g,
	)) {
		if (m[1] !== key) continue;
		const fields = new Map(
			Array.from(
				(m[2] ?? "").matchAll(/(\w+)\s*=\s*(?:\{([^}]+)\}|"([^"]+)"|(\d+))/g),
				(v) => [v[1]?.toLowerCase(), v[2] ?? v[3] ?? v[4]],
			),
		);
		return ["author", "title", "journal", "booktitle", "year"]
			.map((f) => fields.get(f))
			.filter(Boolean)
			.join(" · ");
	}
}
async function cite(ws: WorkspaceView, key: string) {
	const bib = ws.store
		.getState()
		.files.filter((f) => f.editable && f.path.endsWith(".bib"));
	for (const path of [ws.mainFile, ...bib.map((f) => f.path)]) {
		if (!path) continue;
		const doc = await ws.session(path);
		const value = entry(doc.view.state.doc.toString(), key);
		if (value) return value;
	}
	return "";
}
function picture(ws: WorkspaceView, key: string, el: HTMLElement) {
	const files = ws.store.getState().files.filter((f) => f.preview);
	const matches = files.filter(
		(f) =>
			f.path === key ||
			f.path.endsWith(`/${key}`) ||
			f.path.replace(/\.[^.]+$/, "") === key,
	);
	const file =
		matches.find((f) => f.path === key) ??
		(matches.length === 1 ? matches[0] : undefined);
	if (!file) return;
	const image = new Image();
	image.alt = file.path;
	image.src = ws.rpc.fileUrl(file.path, true);
	el.append(image);
}
export function lens(ws: WorkspaceView) {
	return hoverTooltip(
		async (view, pos) => {
			const line = view.state.doc.lineAt(pos);
			const match = Array.from(line.text.matchAll(pattern)).find(
				(m) =>
					line.from + m.index <= pos &&
					line.from + m.index + m[0].length >= pos,
			);
			if (!match?.[2]) return null;
			const el = document.createElement("div");
			el.className = "lens";
			const key = match[2];
			try {
				if (match[1] === "ref" || match[1] === "eqref") {
					reference(view.state.doc.toString(), key, el);
					if (!el.childNodes.length) {
						const label = ws.store
							.getState()
							.outline.labels.find((l) => l.key === key);
						if (label) reference(label.source, key, el);
					}
				} else if (match[1] === "cite")
					el.textContent = await cite(ws, key.split(",")[0]?.trim() ?? "");
				else picture(ws, key, el);
			} catch {
				return null;
			}
			if (!el.childNodes.length) return null;
			const start = line.from + match.index;
			return {
				pos: start,
				end: start + match[0].length,
				above: true,
				create: () => ({ dom: el }),
			};
		},
		{ hoverTime: 360, hideOnChange: true },
	);
}
