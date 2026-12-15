import { createHash } from "node:crypto";
import type { Direction } from "@leaf/protocol";
import type { SourceBlock } from "@leaf/workspace-port";

type Slice = Pick<SourceBlock, "id" | "text">;
type Side = Slice & { hash: string };
export type Language = "zh" | "en";
export const translations = {
	en: { direction: "en-to-zh", targetLanguage: "zh" },
	zh: { direction: "zh-to-en", targetLanguage: "en" },
} as const;

/** The en slot holds the main manuscript, even when its text is Chinese.
 * Existing imports may start with the zh slot instead.
 */
export function translationRoute(
	{
		direction,
		sourceLanguage = "en",
	}: { direction: Direction; sourceLanguage?: Language | undefined },
	sourceSlot: Language = direction === "en-to-zh" ? "en" : "zh",
) {
	const language =
		sourceSlot === "en"
			? sourceLanguage
			: translations[sourceLanguage].targetLanguage;
	return {
		sourceSlot,
		targetSlot: translations[sourceSlot].targetLanguage,
		...translations[language],
	};
}

export type Pair = {
	zh: Side;
	en: Side;
	pinned: boolean;
	untranslated?: Language | undefined;
};

export function digest(text: string) {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Take a new baseline only at creation or after the corresponding write succeeds. */
export function pair(zh: Slice, en: Slice, pinned = false): Pair {
	return {
		zh: { id: zh.id, text: zh.text, hash: digest(zh.text) },
		en: { id: en.id, text: en.text, hash: digest(en.text) },
		pinned,
	};
}

export function status(
	row: Pair,
	zh: string | undefined,
	en: string | undefined,
) {
	const z =
		row.untranslated === "zh" || zh === undefined || digest(zh) !== row.zh.hash;
	const e =
		row.untranslated === "en" || en === undefined || digest(en) !== row.en.hash;
	if (z && e) return "conflict";
	if (z) return "pending";
	return e ? "zh-stale" : row.pinned ? "pinned" : "synced";
}

export type Status = ReturnType<typeof status>;
/** Recompute the decision from both hashes, irrespective of the order of edits. */
export function action(
	row: Pair,
	zh: string,
	en: string,
	lang: Language,
	manual = false,
) {
	const state = status(row, zh, en);
	const forward = lang === "zh";
	if (
		!manual &&
		state !== "conflict" &&
		state !== (forward ? "pending" : "zh-stale")
	)
		return "none";
	return state === "conflict" ||
		(forward && row.pinned) ||
		state === (forward ? "zh-stale" : "pending")
		? "review"
		: "auto";
}
