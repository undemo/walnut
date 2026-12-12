import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import {
	initialize,
	link,
	segments,
	system,
	TranslationQueue,
	translate,
} from "../../packages/bilingual/src/index.ts";
import { NativeBlocks } from "../../packages/native/src/index.ts";
import {
	fakeTranslation,
	preparePaper,
	initial as previous,
} from "../../packages/server/src/fakeTranslation.ts";

async function sample(root) {
	await preparePaper(root);
	const paths = (await readdir(root, { recursive: true }))
		.filter((p) => p.endsWith(".tex"))
		.sort();
	const sources = await Promise.all(
		paths.map(async (path) => ({
			path,
			text: await readFile(`${root}/${path}`, "utf8"),
		})),
	);
	const en = await NativeBlocks.open(root, paths),
		zh = await NativeBlocks.open(root, paths);
	await Promise.all([en.update(sources, []), zh.update(sources, [])]);
	const entries = [];
	for (const { path, text } of sources) {
		const right = segments(await en.blocks(path), text);
		const left = segments(await zh.blocks(path), text);
		for (const [i, row] of link(left, right, "en").entries())
			entries.push({ row, en: right[i], zh: left[i] });
	}
	return entries;
}

function meter() {
	const stats = { requests: 0, input: 0, output: 0 };
	const model = async (system, user) => {
		const output = fakeTranslation(user);
		stats.requests++;
		stats.input += system.length + user.length;
		stats.output += output.length;
		return output;
	};
	return { stats, model };
}

async function measure(entries) {
	const init = meter();
	const signal = new AbortController().signal;
	const counts = await initialize(entries, {
		model: init.model,
		direction: "en-to-zh",
		terms: [],
		signal,
		queue: new TranslationQueue(),
		progress: () => {},
		commit: async (_, r) => ("error" in r ? "failed" : "accepted"),
	});
	assert.equal(counts.failed, 0);
	assert.equal(counts.total, counts.accepted);
	assert.ok(
		counts.total > 130 &&
			init.stats.requests <= 65 &&
			init.stats.input <= 80000,
	);
	const edit = await measureEdit(entries, signal);
	console.log(
		JSON.stringify(
			{
				unit: "UTF-16",
				system: system.length,
				blocks: entries.length,
				counts,
				init: init.stats,
				edit,
			},
			null,
			2,
		),
	);
}

async function measureEdit(entries, signal) {
	const i = entries.findIndex(({ en }) =>
		en.text.startsWith("The shaded wall"),
	);
	assert.ok(i > 0);
	const target = entries[i].en.text;
	const edit = meter();
	const result = await translate(
		edit.model,
		"zh-to-en",
		[
			{
				source: previous.replace("弱", "强"),
				previous,
				target,
				before: entries[i - 1].en.text,
				after: entries[i + 1].en.text,
			},
		],
		[],
		signal,
	);
	assert.deepEqual(result, [
		{ text: target.replace("weaker", "stronger"), review: false },
	]);
	assert.ok(
		system.length <= 200 &&
			edit.stats.requests === 1 &&
			edit.stats.input <= 900 &&
			edit.stats.output <= 256,
	);
	return edit.stats;
}

const root = await mkdtemp("/tmp/leaf-p6-length-");
try {
	await measure(await sample(root));
} finally {
	await rm(root, { recursive: true, force: true });
}
