import type { NativeLocator } from "@leaf/native";
import type { PreviewFrame } from "@leaf/protocol";
import { pino } from "pino";
import { expect, it, vi } from "vitest";
import { Revision } from "./convergence.ts";
import type { LiveSession } from "./engines.ts";
import { Frames } from "./frames.ts";
import { LocationFrames } from "./location.ts";

const hash = "a".repeat(32);
function fixture(
	live?: () => Promise<Pick<LiveSession, "locationMap">>,
	stage: PreviewFrame["stage"] = "live",
) {
	const frames = new Frames(),
		publish = vi.fn();
	const log = pino({ enabled: false });
	const locations = new LocationFrames(
		frames,
		live ??
			(async () => {
				throw Error("unexpected live query");
			}),
		() => [],
		publish,
		log,
	);
	const job = new Revision(1);
	locations.begin(job, !!live, false);
	frames.begin(1);
	const timings = { queueMs: 0, engineMs: 0, totalMs: 0 };
	const page = { index: 1, width: 600, height: 800, hash };
	frames.accept(
		{
			data: { kind: "page", revision: 1, page },
			images: [{ render: async () => Buffer.alloc(0), release: () => {} }],
		},
		stage,
		timings,
	);
	const map: NativeLocator = {
		close: vi.fn(),
		highlights: vi.fn(),
		pageLines: vi.fn(),
		backward: vi.fn(),
		select: vi.fn(),
	};
	return { frames, job, locations, map, timings, log };
}
const req = { revision: 1, seq: 0, page: 1, hash };
it("logs the original live and frozen locator errors before reporting unavailable", async () => {
	const err = Error("missing physical font");
	const fail = async () => {
		throw err;
	};
	const { locations, job, log } = fixture(async () => ({ locationMap: fail }));
	const warn = vi.spyOn(log, "warn");
	await expect(
		locations.query(req, req, false, async () => 1),
	).rejects.toMatchObject({ code: "sync_unavailable" });
	expect(warn).toHaveBeenCalledWith({ err, revision: 1 }, "sync.acquire");
	await locations.prepare({ prepare: fail }, job);
	expect(warn).toHaveBeenCalledWith({ err, revision: 1 }, "sync.prepare");
	locations.close();
});
it("uses the displayed Live pages for jumps if a template font breaks PDF conversion", async () => {
	const read = vi.fn<NonNullable<LiveSession["locationMap"]>>();
	const { frames, job, locations, map } = fixture(
		async () => ({ locationMap: read }),
		"converged",
	);
	await locations.prepare(
		{
			prepare: async () => {
				throw Error("missing template font");
			},
		},
		job,
	);
	const current = frames.current as PreviewFrame;
	const point = { ...req, seq: current.seq };
	expect(current.syncState).toBe("unavailable");
	await expect(
		locations.query(point, point, true, async () => 1),
	).rejects.toMatchObject({ code: "sync_unavailable" });
	const stale = { ...point, hash: "b".repeat(32) };
	await expect(
		locations.query(stale, stale, false, async () => 1),
	).rejects.toMatchObject({ code: "sync_pending" });
	expect(read).not.toHaveBeenCalled();
	read.mockResolvedValue(map);
	const source = { path: "main.tex", lines: [4] };
	const result = await locations.query(
		{ ...point, source },
		undefined,
		false,
		async () => [],
		() => false,
	);
	expect(result).toMatchObject({ ready: true, value: [] });
	await locations.query(point, point, false, async () => 1);
	expect(read.mock.calls[0]?.[3].source).toBeUndefined();
	expect(read.mock.calls[1]?.[3]).toMatchObject({ page: 1, hash });
	expect(map.close).toHaveBeenCalledTimes(2);
	locations.close();
});
it("refuses pending and wrong-image selections and allows a delayed valid selection as other pages publish", async () => {
	const { frames, job, locations, map } = fixture();
	await expect(
		locations.query(req, req, true, async () => 1),
	).rejects.toMatchObject({ code: "sync_pending" });
	await locations.prepare({ prepare: async () => map }, job);
	const wrong = { ...req, hash: "b".repeat(32) };
	await expect(
		locations.query(wrong, wrong, true, async () => 1),
	).rejects.toMatchObject({ code: "sync_pending" });
	const wait = Promise.withResolvers<string>();
	const result = locations.query(req, req, true, () => wait.promise);
	frames.state("ready");
	wait.resolve("same page");
	expect(await result).toMatchObject({
		revision: 1,
		seq: 2,
		value: "same page",
	});
	locations.close();
	expect(map.close).toHaveBeenCalledOnce();
});
it("invalidates an in-flight selection on promotion and reports a failed frozen map", async () => {
	const { job, locations, map, frames } = fixture();
	await locations.prepare({ prepare: async () => map }, job);
	const wait = Promise.withResolvers<string>();
	const result = locations.query(req, req, true, () => wait.promise);
	locations.replace(false);
	wait.resolve("old result");
	await expect(result).rejects.toMatchObject({ code: "sync_pending" });
	await locations.prepare(null, job);
	const current = frames.current as PreviewFrame;
	await expect(
		locations.query(current, undefined, false, async () => 1),
	).rejects.toMatchObject({ code: "sync_unavailable" });
	locations.close();
});
it("finishes the same live click when its closed page record arrives after the pixels", async () => {
	const map: NativeLocator = {
		close: vi.fn(),
		highlights: vi.fn(),
		pageLines: vi.fn(),
		backward: vi.fn(),
		select: vi.fn(),
	};
	const read = vi
		.fn<() => Promise<NativeLocator | null>>()
		.mockResolvedValueOnce(null)
		.mockResolvedValueOnce(map);
	const { locations } = fixture(async () => ({ locationMap: read }));
	const result = locations.query(req, req, false, async () => 42);
	await vi.waitFor(() => expect(read).toHaveBeenCalledOnce());
	locations.changes.published();
	expect(await result).toMatchObject({
		revision: 1,
		value: 42,
		ready: false,
	});
	expect(read).toHaveBeenCalledTimes(2);
	expect(map.close).toHaveBeenCalledOnce();
	locations.close();
});

it("uses one deadline across page events and a slow native read, releasing the late map", async () => {
	vi.useFakeTimers({ toFake: ["performance", "setTimeout", "clearTimeout"] });
	try {
		const delayed = Promise.withResolvers<NativeLocator | null>();
		const read = vi
			.fn<NonNullable<LiveSession["locationMap"]>>()
			.mockResolvedValueOnce(null)
			.mockReturnValue(delayed.promise);
		const { locations, map } = fixture(async () => ({ locationMap: read }));
		const result = locations.query(req, req, false, async () => 1);
		const rejected = expect(result).rejects.toMatchObject({
			code: "sync_pending",
		});
		await vi.advanceTimersByTimeAsync(100);
		expect(read).toHaveBeenCalledTimes(1);
		locations.changes.published();
		await vi.advanceTimersByTimeAsync(39);
		expect(read).toHaveBeenCalledTimes(2);
		expect(read.mock.calls[1]?.[3].waitMs).toBe(40);
		await vi.advanceTimersByTimeAsync(1);
		await rejected;
		delayed.resolve(map);
		await vi.advanceTimersByTimeAsync(1);
		expect(map.close).toHaveBeenCalledOnce();
		locations.close();
	} finally {
		vi.useRealTimers();
	}
});

it("retires a live request immediately when a new edit supersedes its engine reply", async () => {
	const delayed = Promise.withResolvers<NativeLocator | null>();
	const started = Promise.withResolvers<void>();
	const { locations, map } = fixture(async () => ({
		locationMap: () => {
			started.resolve();
			return delayed.promise;
		},
	}));
	const click = locations.query(req, req, false, async () => 1);
	await started.promise;
	locations.begin(new Revision(2), true, true);
	await expect(click).rejects.toMatchObject({ code: "sync_pending" });
	delayed.resolve(map);
	await vi.waitFor(() => expect(map.close).toHaveBeenCalledOnce());
	locations.close();
});
