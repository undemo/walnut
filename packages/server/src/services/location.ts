import { randomUUID } from "node:crypto";
import {
	cropSnapshot,
	type MapOptions,
	type NativeFrozen,
	type NativeLocator,
} from "@leaf/native";
import {
	LeafError,
	type PreviewFrame,
	type PreviewPage,
	type Rect,
	type View,
} from "@leaf/protocol";
import type { Revision } from "./convergence.ts";
import type { LiveSession } from "./engines.ts";
import type { Frames } from "./frames.ts";
import { PageChanges, pending } from "./pageChanges.ts";

export function unavailable() {
	return new LeafError("sync_unavailable", "当前排版无法定位");
}
type Page = View & { page: number; hash: string };
type Picture = { page: PreviewPage; rect: Rect };
type MapRequest = Omit<MapOptions, "waitMs">;
type RequestView = View & Pick<MapOptions, "source">;
type Result<T> = { value: T; revision: number; seq: number; ready: boolean };
function mapRequest(
	req: RequestView,
	point: Page | undefined,
	retained: boolean,
): MapRequest {
	return {
		retained,
		...(point && { page: point.page, hash: point.hash }),
		...(req.source && { source: req.source }),
	};
}
export class LocationFrames {
	readonly changes = new PageChanges();
	private job: Revision | undefined;
	private epoch = 0;
	private minSeq = 0;
	private previous: { revision: number; min: number; max: number } | undefined;
	private ready: NativeLocator | undefined;
	private liveAllowed = false;
	private pictures = new Map<string, Picture>();
	private frames: Frames;
	private live: () => Promise<Pick<LiveSession, "locationMap">>;
	private paths: () => string[];
	private publish: (f: PreviewFrame) => void;
	constructor(
		frames: Frames,
		live: () => Promise<Pick<LiveSession, "locationMap">>,
		paths: () => string[],
		publish: (f: PreviewFrame) => void,
	) {
		this.frames = frames;
		this.live = live;
		this.paths = paths;
		this.publish = publish;
	}
	begin(job: Revision, live: boolean, retain: boolean) {
		const last = this.frames.current;
		this.previous =
			retain && this.liveAllowed && last && this.job?.id === last.revision
				? { revision: last.revision, min: this.minSeq, max: last.seq }
				: undefined;
		this.release();
		this.job = job;
		this.minSeq = 0;
		this.liveAllowed = live;
	}
	private release() {
		this.epoch++;
		this.changes.invalidate();
		this.ready?.close();
		this.ready = undefined;
		this.pictures.clear();
	}
	replace(live: boolean) {
		this.release();
		this.previous = undefined;
		this.liveAllowed = live;
		this.minSeq =
			this.frames.current?.revision === this.job?.id
				? (this.frames.current?.seq ?? -1) + 1
				: 0;
	}
	async prepare(source: Pick<NativeFrozen, "prepare"> | null, job: Revision) {
		const epoch = this.epoch;
		const ready = await source
			?.prepare(this.paths(), job.cancel)
			.catch(() => null);
		if (this.job !== job || this.epoch !== epoch) {
			ready?.close();
			return;
		}
		this.ready = ready ?? undefined;
		const frame = this.frames.state(ready ? "ready" : "unavailable");
		if (frame) {
			this.publish(frame);
			this.changes.published();
		}
	}
	private check(req: View, point?: Page) {
		const frame = this.frames.current,
			job = this.job;
		if (!frame || !job) throw pending();
		const prior = this.previous;
		const retained = !!(
			point &&
			prior &&
			req.revision === prior.revision &&
			req.seq >= prior.min &&
			req.seq <= prior.max
		);
		if (
			!retained &&
			(req.revision !== job.id ||
				frame.revision !== job.id ||
				req.seq < this.minSeq ||
				req.seq > frame.seq)
		)
			throw pending();
		if (
			this.frames.sealed ||
			(frame.syncState === "unavailable" && frame.revision === job.id)
		)
			throw unavailable();
		const page = point
			? frame.pages.find((p) => p.index === point.page)
			: undefined;
		if (point && !page) throw new LeafError("invalid_params", "页号越界");
		if (point && page?.hash !== point.hash) throw pending();
		return { frame, job, page, retained };
	}
	private async acquire(
		job: Revision,
		options: MapRequest,
		remaining: () => number,
	) {
		const session = await this.live();
		const paths = this.paths(),
			waitMs = remaining();
		return await session
			.locationMap?.(job.id, paths, job.cancel, {
				...options,
				waitMs,
			})
			.catch(() => {
				throw unavailable();
			});
	}
	async query<T>(
		req: RequestView,
		point: Page | undefined,
		selection: boolean,
		fn: (
			map: NativeLocator,
			page: PreviewPage | undefined,
			job: Revision,
		) => Promise<T>,
		complete: (value: T) => boolean = () => true,
	) {
		const { job, page, retained } = this.check(req, point),
			epoch = this.epoch;
		const guard = () => {
			if (this.epoch !== epoch) throw pending();
			return this.check(req, point).frame;
		};
		const read = async (map: NativeLocator) => {
			guard();
			try {
				const value = await fn(map, page, job);
				return {
					value,
					revision: job.id,
					seq: guard().seq,
					ready: !!this.ready,
				};
			} catch (err) {
				guard();
				throw err;
			}
		};
		if (this.ready) return await read(this.ready);
		if (selection || !this.liveAllowed) throw pending();
		const options = mapRequest(req, point, retained);
		return await this.waitForMap(job, options, guard, read, complete);
	}
	private waitForMap<T>(
		job: Revision,
		options: MapRequest,
		guard: () => PreviewFrame,
		read: (map: NativeLocator) => Promise<Result<T>>,
		complete: (value: T) => boolean,
	) {
		return this.changes.wait(async (remaining) => {
			if (guard().revision !== job.id) return undefined;
			const frozen = this.ready;
			const map = frozen ?? (await this.acquire(job, options, remaining));
			try {
				remaining();
				guard();
				if (!map && options.retained) throw pending();
				if (!map) return undefined;
				const result = await read(map);
				return frozen || complete(result.value) ? result : undefined;
			} finally {
				if (!frozen) map?.close();
			}
		});
	}
	snapshot(page: PreviewPage, rect: Rect) {
		const id = randomUUID();
		this.pictures.set(id, { page, rect });
		return `/snapshots/${id}.png`;
	}
	async render(id: string) {
		const pic = this.pictures.get(id);
		if (!pic) throw Error("截图已失效");
		const bytes = await this.frames.render(pic.page.hash, 3);
		const png = await cropSnapshot(
			bytes,
			pic.page.width,
			pic.page.height,
			pic.rect,
		);
		if (this.pictures.get(id) !== pic) throw Error("截图已失效");
		return png;
	}
	close() {
		this.release();
		this.job = undefined;
	}
}
