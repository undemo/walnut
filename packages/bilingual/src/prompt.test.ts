import { expect, test, vi } from "vitest";
import { system, translate } from "./prompt.ts";

const signal = new AbortController().signal;

test("translate dense inline math in either direction without retrying reordered markers", async () => {
	const series = Array.from({ length: 10 }, (_, i) => `$x_${i}$`).join(", ");
	const marks = (offset: number) =>
		Array.from({ length: 10 }, (_, i) => `⟦${i + offset}⟧`).join(", ");
	const frequency = "$12.4\\ \\mathrm{GHz}$";
	const en = `Measure ${series} at ${frequency}`;
	const zh = `在${frequency}下测量${series}`;
	for (const direction of ["en-to-zh", "zh-to-en"] as const) {
		const forward = direction === "en-to-zh";
		const output = forward
			? `在⟦10⟧下测量${marks(0)}`
			: `Measure ${marks(1)} at ⟦0⟧`;
		const model = vi.fn(async () => JSON.stringify([output]));
		const result = await translate(
			model,
			direction,
			[{ source: forward ? en : zh }],
			[],
			signal,
		);
		expect(result).toEqual([{ text: forward ? zh : en, review: false }]);
		expect(model).toHaveBeenCalledOnce();
	}
});

test("keep a moved formula in the caption on retry", async () => {
	const model = vi
		.fn(async (_s: string, _u: string) => '["⟦0⟧⟦1⟧在⟦3⟧下测量⟦2⟧⟦4⟧"]')
		.mockResolvedValueOnce('["⟦3⟧⟦0⟧⟦1⟧测量⟦2⟧⟦4⟧"]');
	const result = await translate(
		model,
		"en-to-zh",
		[{ source: "\\caption{Measure $x$ at $y$}" }],
		[],
		signal,
	);
	expect(result).toEqual([
		{ text: "\\caption{在$y$下测量$x$}", review: false },
	]);
	const item = JSON.parse(model.mock.calls[1]?.[1] ?? "").items[0];
	expect(item.movable).toEqual([2, 3]);
	expect(item.boundaries).toEqual({ "⟦1⟧": "{", "⟦4⟧": "}" });
	expect(item.retry).toContain("⟦3⟧ 放回原来的花括号");
});

test("keep the existing reference number aligned when inserting a formula", async () => {
	const input = {
		previous: "见\\ref{x}",
		source: "$E$ 见\\ref{x}",
		target: "see \\ref{x}",
	};
	const model = vi.fn(async (_s: string, _u: string) => '["⟦0⟧ see ⟦1⟧"]');
	const result = await translate(model, "zh-to-en", [input], [], signal);
	expect(model.mock.calls[0]?.[1]).toContain("see ⟦1⟧");
	expect(result).toEqual([{ text: "$E$ see \\ref{x}", review: false }]);
});

test("allow a long prescribed term and send a disproportionate rewrite for review", async () => {
	const input = { source: "强声", previous: "回声", target: "echo" };
	const en = "a very strong signal";
	expect(
		await translate(
			async () => JSON.stringify([en]),
			"zh-to-en",
			[input],
			[{ zh: "强声", en }],
			signal,
		),
	).toEqual([{ text: en, review: false }]);
	const prefix = "保留原文".repeat(20);
	const source = {
		source: `${prefix}新句新句新句`,
		previous: `${prefix}旧句旧句旧句`,
		target: "Original sentence with several untouched words.",
	};
	const model = vi.fn(async () => '["Entirely unrelated wording."]');
	expect(await translate(model, "zh-to-en", [source], [], signal)).toEqual([
		{ text: "Entirely unrelated wording.", review: true },
	]);
	expect(model).toHaveBeenCalledTimes(2);
});
const edit = {
	previous: "较弱回声",
	source: "较强回声",
	target: "We heard a weak echo.",
};

test("bound the one-word request including two clipped neighbors and matched terms", async () => {
	const model = vi.fn(
		async (_s: string, _u: string) => '["We heard a strong echo."]',
	);
	const input = {
		...edit,
		before: `first${"1".repeat(300)}`,
		after: `${"2".repeat(300)}last`,
	};
	const terms = [
		{ zh: "回声", en: "echo" },
		{ zh: "噪声", en: "noise" },
	];
	const result = await translate(model, "zh-to-en", [input], terms, signal);
	expect(result).toEqual([{ text: "We heard a strong echo.", review: false }]);
	expect(model).toHaveBeenCalledOnce();
	const user = model.mock.calls[0]?.[1] ?? "";
	expect(user).toContain("回声");
	expect(user).not.toMatch(/噪声|first|last|tools/);
	expect(system.length).toBeLessThanOrEqual(200);
	expect(system.length + user.length).toBeLessThanOrEqual(900);
});

test("repair only the failed item once", async () => {
	const model = vi
		.fn(async (_s: string, _u: string) => '["见⟦0⟧"]')
		.mockResolvedValueOnce('["墙","见"]');
	const result = await translate(
		model,
		"en-to-zh",
		[{ source: "wall" }, { source: "see \\ref{x}" }],
		[],
		signal,
	);
	expect(result).toEqual([
		{ text: "墙", review: false },
		{ text: "见\\ref{x}", review: false },
	]);
	expect(model).toHaveBeenCalledTimes(2);
	expect(model.mock.calls[1]?.[1]).not.toContain("wall");
	expect(model.mock.calls[1]?.[1]).toContain("缺少占位符 ⟦0⟧");
});

test.each([
	"[]",
	"invalid",
	"[1]",
	'["译文"]',
	'["⟦1⟧"]',
	'["⟦0⟧\\n\\nnew"]',
])("never commit invalid response %s", async (out) => {
	const model = vi.fn(async () => out);
	expect(
		await translate(model, "en-to-zh", [{ source: "see $x$" }], [], signal),
	).toMatchObject([
		{ error: "invalid_translation", detail: expect.any(String) },
	]);
	expect(model).toHaveBeenCalledTimes(2);
});

test("enforce glossary hit in either direction", async () => {
	const terms = [{ zh: "弱", en: "weak" }];
	for (const direction of ["en-to-zh", "zh-to-en"] as const) {
		const source = direction === "en-to-zh" ? "WEAK" : "弱";
		expect(
			await translate(
				async () => '["wrong"]',
				direction,
				[{ source }],
				terms,
				signal,
			),
		).toMatchObject([
			{ error: "invalid_translation", detail: expect.any(String) },
		]);
	}
});

test.each([
	["We heard a very strong new echo.", false],
	["A new signal bounced off the wall.", true],
] as const)("limit local edits %s", async (text, review) => {
	const model = vi.fn(async () => JSON.stringify([text]));
	expect(await translate(model, "zh-to-en", [edit], [], signal)).toEqual([
		{ text, review },
	]);
	expect(model).toHaveBeenCalledTimes(review ? 2 : 1);
});

test("keep the reverse translation local", async () => {
	const input = {
		previous: "Two recorders",
		source: "Three recorders",
		target: "两台录音机",
	};
	const model = async () => '["三台录音机"]';
	expect(await translate(model, "en-to-zh", [input], [], signal)).toEqual([
		{ text: "三台录音机", review: false },
	]);
});

test("invalid inputs stay local and model errors do not leak", async () => {
	const model = vi.fn(async () => {
		throw new Error("private");
	});
	const requests = [
		{ source: "$x" },
		{ source: "x".repeat(4097) },
		{ source: "test" },
	];
	expect(await translate(model, "en-to-zh", requests, [], signal, 0)).toEqual([
		{ error: "invalid_structure" },
		{ error: "block_too_large" },
		{ error: "model_error", detail: "模型服务未完成请求（共 1 次请求）" },
	]);
	expect(model).toHaveBeenCalledOnce();
});

const pulse = {
	previous: "背阴的墙面产生较弱的第二次回波。我们在标注直达声时保留这次回波。",
	source:
		"背阴的墙面产生较弱的第二次回波。我们在标注直达声时单独记录这次回波。",
	target:
		"The shaded wall gives a weaker second return. We preserve this return when annotating the direct arrival.",
};

test("only count the two edited words around this return", async () => {
	const text = pulse.target.replace(
		"preserve this return",
		"record this return separately",
	);
	const model = vi.fn(async (_s: string, _u: string) => JSON.stringify([text]));
	expect(await translate(model, "zh-to-en", [pulse], [], signal)).toEqual([
		{ text, review: false },
	]);
	expect(model).toHaveBeenCalledOnce();
	expect(JSON.parse(model.mock.calls[0]?.[1] ?? "").items[0].change).toEqual([
		{ left: "达声时", from: "保留", to: "单独记录", right: "这次回" },
	]);
});

test("explain unrelated edits in an untouched sentence and review if repeated", async () => {
	const text = pulse.target
		.replace("preserve", "record")
		.replace("gives", "produces");
	const model = vi.fn(async (_s: string, _u: string) => JSON.stringify([text]));
	expect(await translate(model, "zh-to-en", [pulse], [], signal)).toEqual([
		{ text, review: true },
	]);
	expect(model).toHaveBeenCalledTimes(2);
	expect(model.mock.calls[1]?.[1]).toContain("gives→produces 不对应原文改动");
});

test("keep each change and its neighbors masked", async () => {
	const model = vi.fn(async (_s: string, _u: string) => '["new ⟦0⟧ strong"]');
	await translate(
		model,
		"zh-to-en",
		[{ previous: "旧$x$弱", source: "新$x$强", target: "old $x$ weak" }],
		[],
		signal,
	);
	const user = model.mock.calls[0]?.[1] ?? "";
	expect(JSON.parse(user).items[0].change).toEqual([
		{ from: "旧", to: "新", left: "", right: "⟦0⟧弱" },
		{ from: "弱", to: "强", left: "旧⟦0⟧", right: "" },
	]);
	expect(user).not.toContain("$x$");
});

test("report the exact missing term", async () => {
	const model = vi.fn(async (_s: string, _u: string) => '["wrong"]');
	await translate(
		model,
		"zh-to-en",
		[edit],
		[{ zh: "回声", en: "echo" }],
		signal,
	);
	expect(model.mock.calls[1]?.[1]).toContain("缺少术语 echo");
});

test("exclude unchanged words between distant edits in the fraction", async () => {
	const target = "one two three four five six seven eight nine ten";
	const input = {
		previous: "一二三四五六七八九十".repeat(3),
		source: `甲二三四五六七八九乙${"一二三四五六七八九十".repeat(2)}`,
		target,
	};
	const run = async (text: string) =>
		translate(
			async () => JSON.stringify([text]),
			"zh-to-en",
			[input],
			[],
			signal,
		);
	const text = target.replace("one", "first").replace("ten", "last");
	expect(await run(text)).toEqual([{ text, review: false }]);
	const rewrite = text.replace("four", "fourth");
	expect(await run(rewrite)).toEqual([{ text: rewrite, review: true }]);
});

test.each([
	"section",
	"caption",
	"footnote",
	"emph",
	"textbf",
	"subsection*",
])("retry misplaced %s arguments with a specific reason", async (command) => {
	const source = `\\${command}{Performance Degradation}`;
	const model = vi
		.fn(async (_s: string, _u: string) => '["⟦0⟧⟦1⟧性能退化⟦2⟧"]')
		.mockResolvedValueOnce('["⟦0⟧性能退化⟦1⟧⟦2⟧"]');
	expect(await translate(model, "en-to-zh", [{ source }], [], signal)).toEqual([
		{ text: `\\${command}{性能退化}`, review: false },
	]);
	expect(model.mock.calls[1]?.[1]).toContain("花括号内");
});

test("describe misplaced arguments without sending marker instructions to the reader", async () => {
	const result = await translate(
		async () => '["⟦0⟧标题⟦1⟧⟦2⟧"]',
		"en-to-zh",
		[{ source: "\\section{Title}" }],
		[],
		signal,
	);
	expect(result).toEqual([
		{ error: "invalid_translation", detail: "译文把命令中的文字移出了花括号" },
	]);
});

test("retry transient failures, report only the safe HTTP reason, and stop on cancellation", async () => {
	const model = vi.fn(async () => {
		throw Error("429 private");
	});
	const input = [{ source: "Hello" }];
	expect(await translate(model, "en-to-zh", input, [], signal)).toEqual([
		{
			error: "model_error",
			detail: "HTTP 429 请求过于频繁或额度不足（共 4 次请求）",
		},
	]);
	expect(model).toHaveBeenCalledTimes(4);
	const abort = new AbortController();
	const cancelled = translate(model, "en-to-zh", input, [], abort.signal);
	abort.abort();
	await expect(cancelled).rejects.toMatchObject({ name: "AbortError" });
	expect(model).toHaveBeenCalledTimes(5);
}, 8000);
test("recover after timeout without losing the batch", async () => {
	const model = vi
		.fn(async () => '["你好"]')
		.mockRejectedValueOnce(Error("timeout"));
	expect(
		await translate(model, "en-to-zh", [{ source: "Hello" }], [], signal, 1),
	).toEqual([{ text: "你好", review: false }]);
	expect(model).toHaveBeenCalledTimes(2);
});
