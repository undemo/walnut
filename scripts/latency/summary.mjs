import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const dir = join("out/p2/latency", process.argv[2]);
const quantile = (values, p) =>
	values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1];
function summarize(runs, key) {
	const groups = runs.map((r) => [r.samples[key]].flat());
	const times = groups.map((group) =>
		group.map((r) => r.ms).filter(Number.isFinite),
	);
	const single = ["first", "switched"].includes(key);
	const percentile = (p) =>
		single
			? quantile(times.flat(), p)
			: quantile(
					times.map((t) => quantile(t, p)),
					0.5,
				);
	return {
		p50: percentile(0.5),
		p95: percentile(0.95),
		delivered: times.flat().length,
		expected: groups.flat().length,
		rounds: times.map((t) => ({
			p50: quantile(t, 0.5),
			p95: quantile(t, 0.95),
			delivered: t.length,
		})),
	};
}
const result = {};
for (const scale of [1, 2]) {
	const runs = [];
	for (let i = 1; i <= 5; i++)
		runs.push(
			JSON.parse(await readFile(join(dir, `${scale}x-${i}.json`), "utf8")),
		);
	const slow = runs.reduce((a, b) =>
		a.samples.switched.ms > b.samples.switched.ms ? a : b,
	);
	const s = slow.stages;
	const segments = {
		inputToPush: s.push - s.input,
		pushToFrame: s.frame - s.push,
		queue: s.queue,
		engine: s.engine,
		frameToRequest: s.request - s.frame,
		requestToResponse: s.response - s.request,
		responseToDecode: s.decode - s.response,
		decodeToComposite: s.composite - s.decode,
		compositeToPresent: s.present - s.composite,
	};
	assert.ok(Object.values(segments).every(Number.isFinite));
	result[scale] = {
		scenes: Object.fromEntries(
			["first", "switched", "warm", "keys", "cross"].map((k) => [
				k,
				summarize(runs, k),
			]),
		),
		slowestSwitch: {
			round: slow.round,
			ms: slow.samples.switched.ms,
			segments,
			raw: s,
		},
	};
}
await writeFile(join(dir, "summary.json"), JSON.stringify(result, null, 2));
console.log(JSON.stringify(result));
