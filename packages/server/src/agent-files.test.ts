import { execFileSync } from "node:child_process";
import { copyFile, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
	fauxToolCall,
	fauxAssistantMessage as reply,
	type TranscriptContext,
} from "@earendil-works/pi-ai";
import {
	filePath,
	type RpcClient,
	type Session,
	type ToolName,
} from "@leaf/protocol";
import { expect, test, vi } from "vitest";
import { AgentFiles } from "./services/agentFiles.ts";
import { createSession, project, send, start, stop } from "./testPaper.ts";
import { Workspace } from "./workspace/workspace.ts";

const path = filePath.parse("main.tex");
const image = filePath.parse("figures/pulse-window.pdf");
const anchor = { kind: "file" as const, path: image };
const paragraph = "The window spans the reflected pulse.";
const paper = String.raw`\documentclass{article}
\usepackage{graphicx}
\begin{document}
\section{Window Length}
${paragraph}

Another paragraph.
\end{document}
`;
function call(name: ToolName, args: Parameters<typeof fauxToolCall>[1]) {
	return reply(fauxToolCall(name, args), { stopReason: "toolUse" });
}
function last({ messages }: TranscriptContext) {
	const result = messages.at(-1);
	if (result?.role !== "toolResult" || result.content[0]?.type !== "text")
		throw Error("missing result");
	const data: {
		items: { id: string; text: string; title: string; lang?: string }[];
	} = JSON.parse(result.content[0].text);
	return data.items;
}
function read(context: TranscriptContext) {
	const title = last(context).find((i) => i.title.includes("Window Length"));
	if (!title) throw Error("missing heading");
	return call("read_blocks", { ids: [title.id], zh: true });
}
function propose(context: TranscriptContext) {
	const items = last(context);
	const block = items.find((i) => i.text === paragraph);
	if (!block) throw Error("missing paragraph");
	const zh = items.find((i) => i.id === block.id && i.lang === "zh");
	const figure = String.raw`

\begin{figure}[htbp]
  \centering
  \includegraphics[width=0.9\linewidth]{${image}}
  \caption{Pulse integration window}
  \label{fig:pulse-window}
\end{figure}`;
	return call("propose_edit", {
		blockId: block.id,
		after: block.text + figure,
		...(zh
			? {
					zh:
						zh.text +
						figure.replace("Pulse integration window", "脉冲积分窗口"),
				}
			: {}),
	});
}
function checkBudget({ messages }: TranscriptContext, dual: boolean) {
	const content = messages.find((m) => m.role === "user")?.content;
	if (
		!Array.isArray(content) ||
		content.length !== 1 ||
		content[0]?.type !== "text"
	)
		throw Error("expected one text message");
	const user = content[0].text;
	expect(user.match(/pulse-window\.pdf/g)).toHaveLength(1);
	expect(user).toContain('"format":"pdf"');
	expect(user).not.toContain("base64");
	expect(user.length).toBeLessThan(256);
	const results = messages.flatMap((m) =>
		m.role === "toolResult" && m.content[0]?.type === "text"
			? [m.content[0].text]
			: [],
	);
	expect(results[0]).toContain(image);
	expect(results[1]).toContain("sound");
	expect(JSON.parse(results[2] ?? "")).toEqual({
		format: "pdf",
		width: 810,
		height: 405,
		unit: "pt",
		bytes: expect.any(Number),
	});
	const lengths = results.map((r) => r.length);
	expect(lengths).toHaveLength(6);
	for (const [i, max] of [1800, 2400, 256, 3600, 2400, 128].entries())
		expect(lengths[i]).toBeLessThanOrEqual(max);
	console.log(JSON.stringify({ dual, user: user.length, lengths }));
}
async function review(rpc: RpcClient, sessionId: Session["id"]) {
	const question = await vi.waitFor(
		async () => {
			const { runs } = await rpc.call("agent.getSession", { sessionId });
			const events = runs[0]?.events;
			expect(events?.at(-1)?.type).toBe("end");
			return events;
		},
		{ timeout: 6000 },
	);
	expect(question?.[0]).toMatchObject({
		type: "start",
		question: { files: [anchor] },
	});
	expect(question?.at(-1)).toMatchObject({
		reason: "completed",
		usage: { requests: 7 },
	});
	return question;
}
async function run(
	s: Awaited<ReturnType<typeof start>>,
	sessionId: Session["id"],
	dual: boolean,
) {
	const { rpc, fake } = s;
	let final: TranscriptContext | undefined;
	fake.setResponses([
		call("list_dir", { path: "figures" }),
		call("read_file", { path: "refs.bib" }),
		call("image_info", { path: image }),
		call("outline", {}),
		read,
		propose,
		(context) => {
			final = context;
			return reply("请审阅插图。");
		},
	]);
	await rpc.call("agent.prompt", {
		sessionId,
		anchors: [],
		files: [anchor, anchor],
		text: "这是脉冲积分窗口，请把图插到合适的位置。",
	});
	const question = await review(rpc, sessionId);
	if (!final) throw Error("missing final request");
	checkBudget(final, dual);
	const { items } = await rpc.call("patch.list", { sessionId });
	const patch = items[0]?.patch;
	if (patch?.origin !== "agent") throw Error(JSON.stringify(question));
	expect(patch.status).toBe("proposed");
	expect(patch.before).toBe(paragraph);
	return patch;
}
async function init(rpc: RpcClient) {
	await rpc.call("bilingual.init", { direction: "en-to-zh" });
	const status = await vi.waitFor(
		async () => {
			const result = await rpc.call("bilingual.status", { path });
			expect(result.progress?.state).toBe("completed");
			return result;
		},
		{ timeout: 5000 },
	);
	if (!status.shadow) throw Error("missing shadow");
	return status.shadow.path;
}
test.each([
	false,
	true,
])("file → read chapter → review figure, bilingual %s", async (dual) => {
	const root = await project();
	await writeFile(join(root, path), paper);
	await writeFile(join(root, "refs.bib"), "@book{sound,title={Acoustics}}");
	const s = await start(root),
		{ rpc } = s;
	try {
		const sessionId = await createSession(rpc);
		const shadow = dual ? await init(rpc) : undefined;
		await send(rpc.address, "pulse-window.svg");
		const patch = await run(s, sessionId, dual);
		expect((await rpc.call("doc.open", { path })).text).toBe(paper);
		if (shadow)
			expect((await rpc.call("doc.open", { path: shadow })).text).not.toContain(
				image,
			);
		expect((await rpc.call("patch.accept", { id: patch.id })).outcome).toBe(
			"accepted",
		);
		const text = (await rpc.call("doc.open", { path })).text;
		expect(text).toBe(paper.replace(paragraph, patch.after));
		expect(text).toContain(image);
		if (shadow) {
			const zh = (await rpc.call("doc.open", { path: shadow })).text;
			expect(zh).toContain(image);
			expect(zh).toContain("脉冲积分窗口");
			const status = await rpc.call("bilingual.status", { path });
			expect(status.entries.find((e) => e.kind === "caption")?.status).toBe(
				"synced",
			);
		}
	} finally {
		await stop(s);
		await rm(root, { recursive: true });
	}
}, 15000);

test("reject missing, hidden, linked and excessive attachments before prompting", async () => {
	const root = await project(),
		s = await start(root),
		{ rpc } = s;
	try {
		const sessionId = await createSession(rpc);
		const ask = (paths: string[]) =>
			rpc.call("agent.prompt", {
				sessionId,
				text: "插图",
				anchors: [],
				files: paths.map((p) => ({ kind: "file", path: p as typeof path })),
			});
		await symlink("/etc/hosts", join(root, "linked.txt"));
		for (const p of ["../outside", ".leaf/align.json", ".git/config"])
			await expect(ask([p])).rejects.toMatchObject({ code: "invalid_params" });
		for (const p of ["linked.txt", image])
			await expect(ask([p])).rejects.toMatchObject({
				code: "file_unavailable",
			});
		await expect(
			ask(Array.from({ length: 9 }, (_, i) => `${i}.tex`)),
		).rejects.toMatchObject({ code: "selection_too_large" });
		expect(s.fake.state.callCount).toBe(0);
	} finally {
		await stop(s);
		await rm(root, { recursive: true });
	}
});

test("HEIC and TIFF figures are decoded as PNG before viewing", async () => {
	const root = await project();
	await copyFile(
		"fixtures/assets/courtyard-layout.heic",
		join(root, "paper.heic"),
	);
	execFileSync("vips", ["black", join(root, "paper.tiff"), "50", "30"]);
	const workspace = new Workspace(root);
	try {
		const files = new AgentFiles(workspace);
		for (const ext of ["heic", "tiff"]) {
			const figure = await files.view(filePath.parse(`paper.${ext}`));
			expect(figure.mimeType).toBe("image/png");
			expect(figure.data).toMatch(/^iVBOR/);
		}
	} finally {
		await workspace.close();
		await rm(root, { recursive: true });
	}
});
test("view_image returns a PDF page to the model and only dimensions in the journal", async () => {
	const root = await project();
	const s = await start(root);
	try {
		await send(s.server.url, "pulse-window.svg");
		const sessionId = await createSession(s.rpc);
		let content: unknown;
		s.fake.setResponses([
			call("view_image", { path: image }),
			({ messages }) => {
				const result = messages.at(-1);
				if (result?.role === "toolResult") content = result.content;
				return reply("看到了");
			},
		]);
		await s.rpc.call("agent.prompt", {
			sessionId,
			text: "描述图",
			anchors: [],
		});
		await vi.waitFor(
			async () =>
				expect(
					(
						await s.rpc.call("agent.getSession", { sessionId })
					).runs[0]?.events.at(-1),
				).toMatchObject({ type: "end", reason: "completed" }),
			{ timeout: 5000 },
		);
		expect(content).toMatchObject([
			{
				type: "image",
				mimeType: "image/png",
				data: expect.stringMatching(/^iVBOR/),
			},
			{ type: "text", text: expect.stringMatching(/\d+ × \d+ px/) },
		]);
		const journal = await readFile(
			join(root, ".leaf/sessions", `${sessionId}.jsonl`),
			"utf8",
		);
		expect(journal).not.toContain("iVBOR");
		expect(journal).toContain(" px");
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
});

test("a page request returns the displayed sheet and its enclosing figure in one call", async () => {
	const root = await project();
	await writeFile(
		join(root, "main.tex"),
		String.raw`\documentclass{article}
\begin{document}
First page.
\newpage
\begin{figure}[h]
\rule{1.2\linewidth}{25mm}
\caption{Surface profile}
\end{figure}
\end{document}`,
	);
	const s = await start(root);
	try {
		const sessionId = await createSession(s.rpc);
		await vi.waitFor(
			async () =>
				expect((await s.rpc.call("preview.current", {}))?.syncState).toBe(
					"ready",
				),
			{ timeout: 10000 },
		);
		let result: unknown;
		s.fake.setResponses([
			call("view_pdf_page", { page: 2 }),
			({ messages }) => {
				result = messages.at(-1)?.content;
				return reply("已定位");
			},
		]);
		await s.rpc.call("agent.prompt", {
			sessionId,
			text: "第2页超出",
			anchors: [],
			page: 1,
		});
		await vi.waitFor(() => expect(result).toBeDefined(), { timeout: 5000 });
		expect(result).toMatchObject([
			{ type: "text", text: expect.stringContaining("begin{figure}") },
			{ type: "image", data: expect.stringMatching(/^iVBOR/) },
		]);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 20000);

test("current PDF page follows the translated preview and keeps the original block ID", async () => {
	const root = await project();
	const s = await start(root);
	try {
		const { rpc } = s;
		await rpc.call("bilingual.init", { direction: "en-to-zh" });
		const id = await vi.waitFor(
			async () => {
				const state = await rpc.call("bilingual.status", { path });
				expect(state.progress?.accepted).toBe(1);
				return state.entries.find((e) => e.mode === "translate")?.en?.id;
			},
			{ timeout: 5000 },
		);
		expect(id).toBeDefined();
		await rpc.call("preview.select", { translated: true });
		await vi.waitFor(
			async () =>
				expect((await rpc.call("preview.current", {}))?.syncState).toBe(
					"ready",
				),
			{ timeout: 12000 },
		);
		let result = "";
		s.fake.setResponses([
			call("view_pdf_page", {}),
			({ messages }) => {
				result = JSON.stringify(messages.at(-1)?.content[0]);
				return reply("完成");
			},
		]);
		const sessionId = await createSession(rpc);
		await rpc.call("agent.prompt", {
			sessionId,
			text: "看当前页",
			anchors: [],
			page: 1,
		});
		await vi.waitFor(() => expect(result).not.toBe(""), { timeout: 5000 });
		expect(result).toContain("声");
		expect(result).toContain(id);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 20000);
