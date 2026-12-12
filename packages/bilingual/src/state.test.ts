import { expect, test } from "vitest";
import { sample } from "./sample.ts";
import { action, pair, status } from "./state.ts";

const zh = sample(1, "原文"),
	en = sample(2, "draft");
const row = pair(zh, en);
const cases = [
	["synced", "原文", "draft", "none", "none", "auto", "auto"],
	["pending", "改文", "draft", "auto", "none", "auto", "review"],
	["zh-stale", "原文", "new", "none", "auto", "review", "auto"],
	["conflict", "改文", "new", "review", "review", "review", "review"],
] as const;
test.each(
	cases,
)("%s from exact baseline hashes", (state, z, e, userZh, userEn, forward, reverse) => {
	expect(status(row, z, e)).toBe(state);
	expect(action(row, z, e, "zh")).toBe(userZh);
	expect(action(row, z, e, "en")).toBe(userEn);
	expect(action(row, z, e, "zh", true)).toBe(forward);
	expect(action(row, z, e, "en", true)).toBe(reverse);
	const locked = { ...row, pinned: true };
	expect(status(locked, z, e)).toBe(state === "synced" ? "pinned" : state);
	expect(action(locked, z, e, "zh")).toBe(
		userZh === "none" ? "none" : "review",
	);
	expect(action(locked, z, e, "en")).toBe(userEn);
	expect(action(locked, z, e, "en", true)).toBe(reverse);
	expect(action(locked, z, e, "zh", true)).toBe("review");
	expect(status({ ...locked, pinned: false }, z, e)).toBe(state);
	for (const pinned of [true, false]) {
		const accepted = pair({ ...zh, text: z }, { ...en, text: e }, pinned);
		expect(status(accepted, z, e)).toBe(pinned ? "pinned" : "synced");
	}
});

test.each(cases)("undo, failure, rejection and rollback from %s", (_, z, e) => {
	const base = pair({ ...zh, text: z }, { ...en, text: e });
	expect(status(base, `${z} `, e)).toBe("pending");
	expect(status(base, z, `${e} `)).toBe("zh-stale");
	expect(status(base, `${z} `, `${e} `)).toBe("conflict");
	expect(status(base, z, e)).toBe("synced");
	expect(status(base, undefined, e)).toBe("pending");
	expect(status(base, z, undefined)).toBe("zh-stale");
});

test("command-only changes are not normalized away", () => {
	expect(status(row, "原文\\ref{a}", "draft")).toBe("pending");
	expect(status({ ...row, untranslated: "en" }, "原文", "draft")).toBe(
		"zh-stale",
	);
	expect(status({ ...row, untranslated: "zh" }, "原文", "new")).toBe(
		"conflict",
	);
});
