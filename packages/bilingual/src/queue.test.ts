import { afterEach, expect, test, vi } from "vitest";
import { TranslationQueue } from "./queue.ts";

afterEach(() => vi.useRealTimers());

test("debounce restarts after every key, including one at 399 ms", async () => {
	vi.useFakeTimers();
	const queue = new TranslationQueue();
	const model = vi.fn(async () => true);
	const first = queue.schedule("a", model);
	await vi.advanceTimersByTimeAsync(399);
	const last = queue.schedule("a", model);
	await vi.advanceTimersByTimeAsync(399);
	expect(model).not.toHaveBeenCalled();
	await vi.advanceTimersByTimeAsync(1);
	expect(await first).toBeUndefined();
	expect(await last).toBe(true);
	expect(model).toHaveBeenCalledOnce();
});

test("an aborted model that ignores the signal cannot commit its late result", async () => {
	vi.useFakeTimers();
	const queue = new TranslationQueue();
	const delayed = Promise.withResolvers<number>();
	const model = vi.fn((_s: AbortSignal) => delayed.promise);
	const first = queue.schedule("a", model, "manual");
	await vi.advanceTimersByTimeAsync(1);
	const newest = queue.schedule("a", async () => 2, "manual");
	expect(model.mock.calls[0]?.[0].aborted).toBe(true);
	delayed.resolve(1);
	await vi.advanceTimersByTimeAsync(1);
	expect(await Promise.all([first, newest])).toEqual([undefined, 2]);
});

test("two initialization slots leave one for interactive work, capped at three", async () => {
	vi.useFakeTimers();
	const queue = new TranslationQueue();
	const stop = Promise.withResolvers<number>();
	const batch = vi.fn(() => stop.promise);
	const jobs = ["a", "b", "c"].map((key) =>
		queue.schedule(key, batch, "batch"),
	);
	await vi.advanceTimersByTimeAsync(1);
	expect(batch).toHaveBeenCalledTimes(2);
	const run = vi.fn(() => stop.promise);
	jobs.push(
		queue.schedule("d", run, "manual"),
		queue.schedule("e", run, "manual"),
	);
	await vi.advanceTimersByTimeAsync(1);
	expect(run).toHaveBeenCalledOnce();
	queue.clear();
	stop.resolve(1);
	expect(await Promise.all(jobs)).toEqual(Array(5).fill(undefined));
	expect(batch).toHaveBeenCalledTimes(2);
	expect(run).toHaveBeenCalledOnce();
});

test("release failed jobs and complete waiting work", async () => {
	const queue = new TranslationQueue();
	const job = queue.schedule(
		"a",
		async () => {
			throw Error("oops");
		},
		"manual",
	);
	await expect(job).rejects.toThrow("oops");
	expect(await queue.schedule("a", async () => 3, "manual")).toBe(3);
});
