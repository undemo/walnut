import { expect, it } from "vitest";
import { ProjectPool } from "./pool.ts";

it("skips busy projects and retires least recent idle projects down to low water", async () => {
	const retired: string[] = [];
	let usage = 0.9;
	const pool = new ProjectPool({ grace: 20000, usage: () => usage });
	for (const path of ["old", "busy", "first", "second", "other"]) {
		await pool.acquire(path, () => ({
			busy: path === "busy",
			lastUse: 0,
			close: async () => {
				retired.push(path);
				usage -= 0.11;
			},
		}));
	}
	await pool.acquire("old", () => {
		throw Error("opening a second copy");
	});
	await pool.sweep();
	expect(retired).toEqual(["first", "second"]);
	expect(pool.get("busy")).toBeDefined();
	expect(pool.get("old")).toBeDefined();
	await pool.close();
});
it("serializes reopening behind the last checkpoint and shares one instance", async () => {
	const pool = new ProjectPool({ grace: 0, usage: () => 0 });
	const barrier = Promise.withResolvers<void>();
	await pool.acquire("a", () => ({
		busy: false,
		lastUse: 0,
		close: () => barrier.promise,
	}));
	const retiring = pool.sweep();
	let opened = 0;
	const get = () =>
		pool.acquire("a", () => {
			opened++;
			return { busy: false, lastUse: 0, close: async () => {} };
		});
	const both = Promise.all([get(), get()]);
	expect(opened).toBe(0);
	barrier.resolve();
	await retiring;
	const [a, b] = await both;
	expect(a).toBe(b);
	expect(opened).toBe(1);
	await pool.close();
});
