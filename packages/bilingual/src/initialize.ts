import type { Direction, Term } from "@leaf/protocol";
import type { SourceBlock } from "@leaf/workspace-port";
import { type Model, type Translation, translate } from "./prompt.ts";
import type { TranslationQueue } from "./queue.ts";
import { type Pair, status } from "./state.ts";

export type Candidate = { row: Pair; zh: SourceBlock; en: SourceBlock };
type Counts = {
	total: number;
	accepted: number;
	failed: number;
	skipped: number;
};
type Options = {
	model: Model;
	retries?: number;
	direction: Direction;
	terms: Term[];
	queue: TranslationQueue;
	signal: AbortSignal;
	commit: (
		item: Candidate,
		result: Translation,
		signal: AbortSignal,
	) => Promise<"accepted" | "failed" | "skipped">;
	progress: (counts: Counts) => void;
};

function batches(rows: Candidate[], lang: "zh" | "en") {
	const groups: Candidate[][] = [];
	let size = 0;
	for (const item of rows) {
		const source = item[lang];
		let batch = groups.at(-1);
		if (
			!batch ||
			batch[0]?.[lang].path !== source.path ||
			batch.length === 4 ||
			size + source.text.length > 1800
		) {
			batch = [];
			groups.push(batch);
			size = 0;
		}
		batch.push(item);
		size += source.text.length;
	}
	return groups;
}

async function processBatch(
	batch: Candidate[],
	options: Options,
	counts: Counts,
	signal: AbortSignal,
) {
	const { direction, model, terms, commit, progress } = options;
	const lang = direction === "zh-to-en" ? "zh" : "en";
	const requests = batch.map((item) => ({ source: item[lang].text }));
	const results = await translate(
		model,
		direction,
		requests,
		terms,
		signal,
		options.retries,
	);
	for (const [i, result] of results.entries()) {
		signal.throwIfAborted();
		const item = batch[i];
		if (item) counts[await commit(item, result, signal)]++;
	}
	progress({ ...counts });
}

/** Resume only unfinished rows whose target is still untouched. Persist successes via commit. */
export async function initialize(entries: Candidate[], options: Options) {
	const { signal, queue, progress, direction } = options;
	const lang = direction === "zh-to-en" ? "zh" : "en";
	const remaining = entries.filter(({ row }) => row.untranslated === lang);
	const pending = remaining.filter(
		({ row, zh, en }) =>
			!row.pinned &&
			status(row, zh.text, en.text) ===
				(lang === "zh" ? "pending" : "zh-stale"),
	);
	const counts = {
		total: remaining.length,
		accepted: 0,
		failed: 0,
		skipped: remaining.length - pending.length,
	};
	const work = batches(pending, lang).values();
	async function run(key: string) {
		const cancel = () => queue.cancel(key);
		signal.addEventListener("abort", cancel, { once: true });
		try {
			while (!signal.aborted) {
				const batch = work.next().value;
				if (!batch) break;
				await queue.schedule(
					key,
					(s) => processBatch(batch, options, counts, s),
					"batch",
				);
			}
		} finally {
			signal.removeEventListener("abort", cancel);
		}
	}
	progress({ ...counts });
	await Promise.all([run("init:0"), run("init:1")]);
	return counts;
}
