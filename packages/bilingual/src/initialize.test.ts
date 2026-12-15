import { filePath } from "@leaf/protocol";
import { expect, test, vi } from "vitest";
import { type Candidate, initialize } from "./initialize.ts";
import { TranslationQueue } from "./queue.ts";
import { sample } from "./sample.ts";
import { pair, translationRoute } from "./state.ts";

function rows(count: number): Candidate[] {
	return Array.from({ length: count }, (_, i) => {
		const zh = sample(i, `source${i}`),
			en = sample(i + 100, zh.text);
		return { zh, en, row: { ...pair(zh, en), untranslated: "en" } };
	});
}
function options(controller = new AbortController()) {
	return {
		model: vi.fn(async (_system: string, user: string) => {
			const { items }: { items: { source: string }[] } = JSON.parse(user);
			return JSON.stringify(items.map((item) => `译文${item.source}`));
		}),
		terms: [],
		route: translationRoute({ direction: "en-to-zh" }),
		signal: controller.signal,
		queue: new TranslationQueue(),
		progress: vi.fn(),
		commit: vi.fn(async (item: Candidate) => {
			item.row = pair(item.zh, item.en);
			return "accepted" as const;
		}),
	};
}

test("group by file, four items and 1800 characters, skip locks or manual edits", async () => {
	const items = rows(10),
		opts = options();
	for (const [i, item] of items.entries()) {
		if (i === 0) item.row.pinned = true;
		if (i === 1) item.zh.text = "edited";
		if (i === 2) item.en.text = "a".repeat(1800);
		if (i === 9) item.en = { ...item.en, path: filePath.parse("second.tex") };
	}
	const counts = await initialize(items, opts);
	expect(counts).toEqual({ total: 10, accepted: 8, failed: 0, skipped: 2 });
	expect(opts.model).toHaveBeenCalledTimes(4);
	expect(opts.progress).toHaveBeenLastCalledWith(counts);
	expect((await initialize(items, opts)).total).toBe(2);
	expect(opts.model).toHaveBeenCalledTimes(4);
});

test("cancel mid-batch, keep committed rows and resume only unfinished work", async () => {
	const items = rows(15),
		controller = new AbortController();
	const opts = options(controller);
	opts.commit.mockImplementationOnce(async (item) => {
		item.row = pair(item.zh, item.en);
		controller.abort();
		return "accepted";
	});
	await initialize(items, opts);
	expect(opts.commit).toHaveBeenCalledOnce();
	expect((await initialize(items, options())).accepted).toBe(14);
	expect((await initialize(items, options())).total).toBe(0);
});

test("failed items remain eligible and the next batch still commits", async () => {
	const items = rows(6),
		opts = options();
	opts.model.mockRejectedValueOnce(Error("offline"));
	const counts = await initialize(items, {
		...opts,
		retries: 0,
		commit: async (item, result) =>
			"error" in result ? "failed" : opts.commit(item),
	});
	expect(counts).toMatchObject({ failed: 4, accepted: 2 });
	expect((await initialize(items, options())).accepted).toBe(4);
});

test("Chinese manuscript keeps the en slot and translates both ways", async () => {
	const table = { direction: "en-to-zh", sourceLanguage: "zh" } as const;
	const route = translationRoute(table);
	const opts = options();
	const items = rows(1);
	for (const item of items) {
		item.en.text = "中文原稿";
		item.zh.text = "Pending";
		item.row = { ...pair(item.zh, item.en), untranslated: "en" };
	}
	await initialize(items, { ...opts, route });
	const user = opts.model.mock.calls[0]?.[1];
	expect(user).toContain("中文原稿");
	expect(user).toContain("zh-to-en");
	expect(route.targetLanguage).toBe("en");
	expect(translationRoute(table, "zh")).toMatchObject({
		direction: "en-to-zh",
		targetSlot: "en",
		targetLanguage: "zh",
	});
});

test("Chinese import translates the original, not the ASCII target", async () => {
	const items = rows(1),
		opts = options();
	for (const item of items) {
		item.en.text = "Pending";
		item.zh.text = "中文草稿";
		item.row = { ...pair(item.zh, item.en), untranslated: "zh" };
	}
	await initialize(items, {
		...opts,
		route: translationRoute({ direction: "zh-to-en" }),
	});
	const user = opts.model.mock.calls[0]?.[1];
	expect(user).toContain("中文草稿");
	expect(user).not.toContain("Pending");
});
