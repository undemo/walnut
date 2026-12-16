import { rm } from "node:fs/promises";
import { setTimeout as pause } from "node:timers/promises";
import {
	fauxToolCall,
	fauxAssistantMessage as reply,
} from "@earendil-works/pi-ai";
import {
	type FilePath,
	filePath,
	type RpcClient,
	type Session,
} from "@leaf/protocol";
import { expect, test, vi } from "vitest";
import { open } from "./bilingual-writes.cases.ts";
import { edit, project, start, stop } from "./testPaper.ts";

type Service = Awaited<ReturnType<typeof start>>;
const path = filePath.parse("main.tex");
async function select(rpc: RpcClient, p: FilePath, quote: string) {
	const { text, version } = await rpc.call("doc.open", { path: p });
	const from = text.indexOf(quote);
	return rpc.call("agent.selection", {
		path: p,
		version,
		range: { from, to: from + quote.length },
	});
}
async function proposal(
	s: Service,
	source: FilePath,
	edits: { after: string; zh?: string }[],
) {
	const { fake, rpc } = s;
	fake.setResponses([
		...edits.map((e) =>
			reply(fauxToolCall("propose_edit", { selection: 1, ...e }), {
				stopReason: "toolUse",
			}),
		),
		reply("请审阅"),
	]);
	const [model] = (await rpc.call("agent.listModels", {})).models;
	if (!model) throw Error("missing model");
	const { session } = await rpc.call("agent.createSession", {
		model,
		thinking: "off",
	});
	const { anchors } = await select(
		rpc,
		source,
		source === path ? "Test" : "声",
	);
	if (source !== path)
		expect(anchors[0]).toMatchObject({
			path,
			quote: "Test",
			zh: { quote: "声" },
		});
	const sessionId = session.id;
	await rpc.call("agent.prompt", { sessionId, text: "改写", anchors });
	return waitProposal(rpc, sessionId);
}
async function waitProposal(rpc: RpcClient, sessionId: Session["id"]) {
	const events = await vi.waitFor(
		async () => {
			const result = await rpc.call("agent.getSession", { sessionId });
			expect(result.session.running).toBe(false);
			return result.runs.flatMap((r) => r.events);
		},
		{ timeout: 5000 },
	);
	const errors = events.flatMap((e) =>
		e.type === "tool-end" && e.isError ? [e.summary] : [],
	);
	const items = (await rpc.call("patch.list", { sessionId })).items;
	const item = items[0];
	if (!item) throw Error(`missing patch ${JSON.stringify(errors)}`);
	expect(items).toHaveLength(1);
	return { item, errors };
}
async function exercise(fn: (s: Service, zh: FilePath) => Promise<void>) {
	const root = await project(),
		s = await start(root);
	try {
		await fn(s, await open(s.rpc));
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}
test(
	"selection carries Chinese, tool errors are actionable and an insertion commits both sides once",
	() =>
		exercise(async (s, zh) => {
			const { rpc } = s;
			const { item, errors } = await proposal(s, zh, [
				{ after: "Example" },
				{ after: "Example", zh: "例\n\n新段" },
				{ after: "Example $x$", zh: "示例" },
				{ after: "Test\n\nExample", zh: "声\n\n示例" },
			]);
			expect(errors).toEqual([
				expect.stringContaining("zh"),
				expect.stringContaining("段数"),
				expect.stringContaining("公式"),
			]);
			expect(item.zhLocation).toBeDefined();
			const calls = vi.fn(() => reply('["Unexpected"]'));
			s.fake.setResponses([calls]);
			const result = await rpc.call("patch.accept", { id: item.patch.id });
			expect(result.outcome).toBe("accepted");
			await pause(700);
			expect(calls).not.toHaveBeenCalled();
			const info = await rpc.call("bilingual.status", { path });
			expect(info.entries.filter((e) => e.mode === "translate")).toHaveLength(
				2,
			);
			expect(info.entries.every((e) => e.status === "synced")).toBe(true);
			expect(
				(await select(rpc, zh, "声\n\n示例")).anchors.map((a) => a.quote),
			).toEqual(["Test", "Example"]);
			expect(
				(await rpc.call("history.list", {})).entries.filter(
					(e) => e.source === "agent",
				),
			).toHaveLength(1);
		}),
	15000,
);
test("accept paired edits when a formula moves ahead of a reference within the same group", () =>
	exercise(async (s, zh) => {
		const { errors } = await proposal(s, zh, [
			{ after: "See \\ref{r} at $x$", zh: "在$x$下见\\ref{r}" },
		]);
		expect(errors).toEqual([]);
	}));
test.each(["en", "zh"])(
	"concurrent %s edit blocks the entire paired proposal",
	(side) =>
		exercise(async (s, zh) => {
			const { rpc } = s;
			const { item } = await proposal(s, zh, [
				{ after: "Changed", zh: "修改" },
			]);
			if (side === "en") await edit(rpc, path, "Test", "Manual");
			else await edit(rpc, zh, "声", "手改");
			await vi.waitFor(async () =>
				expect(
					(await rpc.call("bilingual.status", { path })).entries.some(
						(e) => e.activity === "queued",
					),
				).toBe(true),
			);
			expect(
				(await rpc.call("patch.accept", { id: item.patch.id })).outcome,
			).toBe("conflicted");
			expect((await rpc.call("doc.open", { path })).text).not.toContain(
				"Changed",
			);
			expect((await rpc.call("doc.open", { path: zh })).text).not.toContain(
				"修改",
			);
		}),
	15000,
);
test(
	"English follows through a lock exactly once, both edits conflict",
	() =>
		exercise(async ({ rpc, fake }, zh) => {
			const row = (await rpc.call("bilingual.status", { path })).entries.find(
				(e) => e.mode === "translate",
			);
			if (!row?.en) throw Error("not paired");
			await rpc.call("bilingual.pin", { enBlockId: row.en.id, pinned: true });
			const calls = vi.fn(() => reply('["回声"]'));
			fake.setResponses([calls, calls, calls]);
			await edit(rpc, path, "Test", "Echo");
			await vi.waitFor(async () =>
				expect((await rpc.call("doc.open", { path: zh })).text).toContain(
					"回声",
				),
			);
			await pause(650);
			expect(calls).toHaveBeenCalledOnce();
			await edit(rpc, path, "Echo", "Manual");
			await edit(rpc, zh, "回声", "手改");
			await vi.waitFor(async () =>
				expect(
					(await rpc.call("bilingual.status", { path })).entries.some(
						(e) => e.status === "conflict",
					),
				).toBe(true),
			);
			await expect(select(rpc, zh, "手改")).rejects.toMatchObject({
				code: "selection_conflict",
			});
		}),
	15000,
);
test(
	"unpaired Chinese selection reports the missing alignment",
	() =>
		exercise(async ({ rpc }, zh) => {
			await edit(rpc, zh, "声", "声\n\n新段");
			await vi.waitFor(async () =>
				expect(
					(await rpc.call("bilingual.status", { path })).entries.some(
						(e) => e.zh && !e.en,
					),
				).toBe(true),
			);
			await expect(select(rpc, zh, "新段")).rejects.toMatchObject({
				code: "selection_unpaired",
			});
		}),
	15000,
);
test("an English proposal made before enabling bilingual triggers a single translation", async () => {
	const root = await project(),
		s = await start(root);
	try {
		const { item } = await proposal(s, path, [{ after: "Example" }]);
		const calls = vi.fn(() => reply('["示例"]'));
		s.fake.setResponses([reply('["声"]'), calls, calls]);
		const zh = await open(s.rpc);
		expect(
			(await s.rpc.call("patch.accept", { id: item.patch.id })).outcome,
		).toBe("accepted");
		await vi.waitFor(
			async () =>
				expect((await s.rpc.call("doc.open", { path: zh })).text).toContain(
					"示例",
				),
			{ timeout: 4000 },
		);
		await pause(600);
		expect(calls).toHaveBeenCalledOnce();
	} finally {
		await stop(s);
		await rm(root, { recursive: true, force: true });
	}
}, 15000);
test(
	"editing English last proposes Chinese for review and does not overwrite the manual text",
	() =>
		exercise(async ({ rpc, fake }, zh) => {
			const calls = vi.fn(() => reply('["示例"]'));
			fake.setResponses([calls, calls]);
			await edit(rpc, zh, "声", "手改");
			await edit(rpc, path, "Test", "Example");
			await vi.waitFor(
				async () => {
					const info = await rpc.call("bilingual.status", { path });
					expect(
						info.entries.find((e) => e.mode === "translate"),
					).toMatchObject({
						status: "conflict",
						activity: "review",
						direction: "en-to-zh",
						proposal: { patch: { before: "手改", after: "示例" } },
					});
				},
				{ timeout: 4000 },
			);
			expect(calls).toHaveBeenCalledOnce();
			expect((await rpc.call("doc.open", { path: zh })).text).toContain("手改");
			expect((await rpc.call("doc.open", { path })).text).toContain("Example");
		}),
	15000,
);
