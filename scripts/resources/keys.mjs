import assert from "node:assert/strict";
import { setTimeout as pause } from "node:timers/promises";
import { chapter } from "../e2e/session.mjs";

export async function typeKeys(rpc) {
	const starts = [];
	const doc = await rpc.call("doc.open", { path: chapter });
	const marks = ["H22aA", "H22bA", "H22cA"];
	for (let i = 0; i < 300; i++) {
		const sent = performance.now(),
			at = doc.text.indexOf("} ", doc.text.indexOf(marks[i % 3])) + 2;
		assert.ok(at > 1);
		starts.push(sent);
		const changes = [at, [0, "仍"], doc.text.length - at];
		const response = await rpc.call("doc.push", {
			path: chapter,
			version: doc.version++,
			visiblePage: 10,
			updates: [{ clientID: "stress", changes }],
		});
		assert.ok(response.accepted);
		doc.text = `${doc.text.slice(0, at)}仍${doc.text.slice(at)}`;
		await pause(Math.max(0, 80 + sent - performance.now()));
	}

	return { marks, starts };
}

export async function until(fn) {
	const end = Date.now() + 165000;
	while (!fn()) {
		if (Date.now() > end) throw Error("timeout");
		await pause(25);
	}
}
function stats(values) {
	const sorted = values.toSorted((a, b) => a - b);
	return [0.5, 0.95].map((p) => sorted[Math.ceil(p * values.length) - 1]);
}
export async function measureTyping(rpc, frames) {
	const first = frames.at(-1).revision;
	const { starts } = await typeKeys(rpc);
	await until(() =>
		frames.some((f) => f.stage === "converged" && f.revision === first + 300),
	);
	const keys = starts.map((start, i) => {
		const f = frames.find(
			(f) => f.stage === "live" && f.revision === first + i + 1,
		);
		return {
			start,
			revision: first + i + 1,
			ms: f?.at - start,
			queue: f?.timings.queueMs,
			engine: f?.timings.engineMs,
			delivered: f?.at < (starts[i + 1] ?? Infinity),
		};
	});
	const present = keys.filter((k) => Number.isFinite(k.ms));
	return {
		first,
		keys,
		count: present.length,
		delivered: keys.filter((k) => k.delivered).length,
		ms: stats(present.map((k) => k.ms)),
		queue: stats(present.map((k) => k.queue)),
		engine: stats(present.map((k) => k.engine)),
	};
}
