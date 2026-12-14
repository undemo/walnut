import { rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { filePath } from "@leaf/protocol";
import { expect, test } from "vitest";
import { edit, project, start, stop } from "./testPaper.ts";

test("project outline interleaves nested files and reflects unopened labels and live edits", async () => {
	const root = await project();
	const sources = {
		"main.tex": String.raw`\documentclass{article}
\begin{document}
% \input{unused}
\section{First}
\input{./child}
\section{Last}
\include{other.tex}
\input{child}
\end{document}`,
		"child.tex": String.raw`\subsection{A}
\input nested
\iffalse\input{main}\fi
\subsection*{B}
% \label{ignore}
\begin{verbatim}
\input{unused}
\end{verbatim}`,
		"nested.tex": String.raw`\subsubsection{Nested}
\begin{equation}\label{velocity}
v=1
\end{equation}`,
		"other.tex": "\\subsection{C}",
		"unused.tex": "\\section{Unused}",
	};
	for (const [path, text] of Object.entries(sources))
		await writeFile(join(root, path), text);
	const s = await start(root, false);
	try {
		const outline = () => s.rpc.call("project.outline", {});
		const { items, labels } = await outline();
		expect(items.map((h) => h.title)).toEqual([
			"First",
			"A",
			"Nested",
			"B",
			"Last",
			"C",
		]);
		expect(items[2]?.parentId).toBe(items[1]?.id);
		expect(items[5]?.parentId).toBe(items[4]?.id);
		expect(labels).toEqual([
			{
				key: "velocity",
				path: "nested.tex",
				source: expect.stringContaining("v=1"),
			},
		]);
		const nested = filePath.parse("nested.tex");
		await edit(s.rpc, nested, "v=1", "v=2");
		expect((await outline()).labels[0]?.source).toContain("v=2");
		await edit(s.rpc, nested, "Nested", "Changed");
		expect((await outline()).items[2]).toMatchObject({
			title: "Changed",
			path: nested,
			version: 2,
		});
		await edit(
			s.rpc,
			nested,
			"\\begin{equation}",
			"Broken \\frac{a}{\n\\begin{equation}",
		);
		expect((await outline()).items[2]?.title).toBe("Changed");
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 15000);
