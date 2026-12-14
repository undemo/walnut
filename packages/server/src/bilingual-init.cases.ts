import { readFile, rm, writeFile } from "node:fs/promises";
import { fauxAssistantMessage } from "@earendil-works/pi-ai";
import { type FilePath, filePath, type RpcClient } from "@leaf/protocol";
import { expect, test, vi } from "vitest";

import { answer, edit, project, start, stop } from "./testPaper.ts";

async function importDraft(
	s: Awaited<ReturnType<typeof start>>,
	draft: FilePath,
	text: string,
) {
	const direction = "zh-to-en";
	await expect(
		s.rpc.call("bilingual.init", {
			direction,
			drafts: [{ path: filePath.parse("main.tex"), text }],
		}),
	).rejects.toMatchObject({ code: "init_conflict" });
	await s.rpc.call("bilingual.init", {
		direction,
		drafts: [{ path: draft, text }],
	});
	await vi.waitFor(
		async () =>
			expect(
				(await s.rpc.call("bilingual.status", { path: draft })).progress
					?.accepted,
			).toBe(2),
		{ timeout: 5000 },
	);
	expect((await s.rpc.call("doc.open", { path: draft })).text).toContain(
		"\\section{Translated paragraph.}",
	);
	expect(await s.rpc.call("bilingual.init", { direction })).toMatchObject({
		total: 0,
	});
}
test("import a Chinese draft and reopen without credentials", async () => {
	const root = await project();
	let s = await start(root);
	const draft = filePath.parse("draft.tex");
	const text = "\\section{声学}\n\n声学研究。\n";
	try {
		const direction = "zh-to-en";
		await importDraft(s, draft, text);
		await stop(s);
		s = await start(root, false);
		const status = await s.rpc.call("bilingual.status", { path: draft });
		expect(status.available).toBe(false);
		expect(status.unfinished).toBe(false);
		expect(
			(
				await s.rpc.call("bilingual.status", {
					path: filePath.parse("main.tex"),
				})
			).pairedPath,
		).toBe(draft);
		if (!status.shadow) throw Error("expected shadow");
		expect(
			(await s.rpc.call("doc.open", { path: status.shadow.path })).text,
		).toBe(text);
		await expect(
			s.rpc.call("bilingual.init", { direction }),
		).rejects.toMatchObject({ code: "model_unavailable" });
		const files = await s.rpc.call("fs.list", {});
		expect(files.some((f) => f.path.startsWith("."))).toBe(false);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 20000);

test("cancel, restart, fail and retry unfinished work", async () => {
	const root = await project();
	let s = await start(root);
	const direction = "en-to-zh",
		path = filePath.parse("main.tex");
	try {
		const { runId } = await s.rpc.call("bilingual.init", { direction });
		await s.rpc.call("bilingual.cancel", { runId });
		expect(
			(await s.rpc.call("bilingual.status", { path })).progress?.state,
		).toBe("cancelled");
		await stop(s);
		s = await start(root);
		expect((await s.rpc.call("bilingual.status", { path })).unfinished).toBe(
			true,
		);
		s.fake.setResponses([
			fauxAssistantMessage("invalid"),
			fauxAssistantMessage("invalid"),
			answer,
		]);
		await s.rpc.call("bilingual.init", { direction });
		await vi.waitFor(
			async () =>
				expect(
					(await s.rpc.call("bilingual.status", { path })).progress?.failed,
				).toBe(1),
			{ timeout: 4000 },
		);
		await s.rpc.call("bilingual.init", { direction });
		await vi.waitFor(
			async () =>
				expect(
					(await s.rpc.call("bilingual.status", { path })).progress?.accepted,
				).toBe(1),
			{ timeout: 4000 },
		);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 20000);

async function shortDraft(rpc: RpcClient, path: FilePath) {
	await rpc.call("bilingual.init", {
		direction: "zh-to-en",
		drafts: [{ path, text: "回声。\n" }],
	});
	const status = () => rpc.call("bilingual.status", { path });
	await vi.waitFor(async () =>
		expect((await status()).progress?.accepted).toBe(1),
	);
	const { shadow, entries } = await status();
	const enBlockId = entries[0]?.en?.id;
	if (!shadow || !enBlockId) throw Error("expected pair");
	return { shadow, enBlockId, status };
}
test("file-edge insertions respect locked neighbors, rejection and unlock", async () => {
	const root = await project(),
		s = await start(root),
		{ rpc } = s;
	const path = filePath.parse("short.tex");
	try {
		const { shadow, enBlockId, status } = await shortDraft(rpc, path);
		s.fake.setResponses(
			["First.", "First.", "Last."].map((t) =>
				fauxAssistantMessage(JSON.stringify([t])),
			),
		);
		await rpc.call("bilingual.pin", { enBlockId, pinned: true });
		await edit(rpc, shadow.path, "回声。", "开始。\n\n回声。");
		const review = await vi.waitFor(
			async () => {
				const entry = (await status()).entries.find(
					(e) => e.activity === "review",
				);
				if (!entry?.proposal || !entry.zh) throw Error("missing proposal");
				return { id: entry.proposal.patch.id, zhBlockId: entry.zh.id };
			},
			{ timeout: 3000 },
		);
		await rpc.call("patch.reject", { id: review.id });
		await rpc.call("bilingual.pin", { enBlockId, pinned: false });
		const en = async () => (await rpc.call("doc.open", { path })).text;
		expect(await en()).not.toContain("First.");
		await rpc.call("bilingual.retranslate", { zhBlockId: review.zhBlockId });
		await vi.waitFor(async () => expect(await en()).toMatch(/^First\./));
		await edit(rpc, shadow.path, "回声。", "回声。\n\n结束。");
		await vi.waitFor(
			async () => expect((await en()).trim()).toMatch(/Last\.$/),
			{ timeout: 3000 },
		);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 15000);

test("translate only included sources and resume a newly linked file without repeating work", async () => {
	const root = await project();
	const path = filePath.parse("main.tex");
	await writeFile(
		`${root}/main.tex`,
		"\\documentclass{article}\n\\begin{document}\nEnglish.\n\\input{child}\n% \\input{sample}\n\\end{document}\n",
	);
	await writeFile(`${root}/child.tex`, "Child.\n\\include{part}\n");
	await writeFile(`${root}/part.tex`, "Part.\n");
	await writeFile(`${root}/sample.tex`, "Unused.\n");
	const s = await start(root);
	const status = () => s.rpc.call("bilingual.status", { path });
	try {
		const run = async (total: number) => {
			const { runId } = await s.rpc.call("bilingual.init", {
				direction: "en-to-zh",
			});
			await vi.waitFor(
				async () =>
					expect((await status()).progress).toMatchObject({
						runId,
						state: "completed",
						accepted: total,
						total,
					}),
				{ timeout: 6000 },
			);
		};
		await run(3);
		await expect(readFile(`${root}/.leaf/zh/sample.tex`)).rejects.toMatchObject(
			{ code: "ENOENT" },
		);
		await edit(s.rpc, path, "% \\input{sample}", "\\input{sample}");
		expect((await status()).unfinished).toBe(true);
		await run(1);
		expect(await readFile(`${root}/.leaf/zh/sample.tex`, "utf8")).toContain(
			"声",
		);
		await run(0);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 16000);

test("show a sanitized provider failure after the configured number of attempts", async () => {
	const root = await project(),
		s = await start(root);
	try {
		const path = filePath.parse("main.tex");
		await s.rpc.call("bilingual.configure", { retries: 1 });
		s.fake.setResponses(
			Array.from({ length: 2 }, () => ({
				...fauxAssistantMessage(""),
				stopReason: "error" as const,
				errorMessage: "HTTP 429 private",
			})),
		);
		await s.rpc.call("bilingual.init", { direction: "en-to-zh" });
		await vi.waitFor(
			async () => {
				const status = await s.rpc.call("bilingual.status", { path });
				expect(status.entries.find((e) => e.error)).toMatchObject({
					error: "model_error",
					detail: "HTTP 429 请求过于频繁或额度不足（共 2 次请求）",
				});
				expect(status.requests).toBe(2);
			},
			{ timeout: 5000 },
		);
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 10000);
