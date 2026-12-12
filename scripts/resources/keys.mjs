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
