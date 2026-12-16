import { existsSync, readFileSync } from "node:fs";
import { freemem, totalmem } from "node:os";
import { pathKey, windows } from "../workspace/paths.ts";

// cgroup v2 和 v1（如 Alibaba Cloud Linux 8）的文件名不同；无上限时 v2 为 "max"，v1 为接近 2^63 的数。
const cgroups = [
	{
		dir: "/sys/fs/cgroup/memory.",
		max: "max",
		used: "current",
		cache: "inactive_file",
	},
	{
		dir: "/sys/fs/cgroup/memory/memory.",
		max: "limit_in_bytes",
		used: "usage_in_bytes",
		cache: "total_inactive_file",
	},
];
const cgroup = cgroups.find((c) => existsSync(c.dir + c.max));
export function memoryUsage() {
	if (process.platform !== "linux") return 1 - freemem() / totalmem();
	const info = readFileSync("/proc/meminfo", "utf8");
	const total = Number(/MemTotal:\s*(\d+)/.exec(info)?.[1]) * 1024;
	if (cgroup) {
		const read = (name: string) => readFileSync(cgroup.dir + name, "utf8");
		const max = Number(read(cgroup.max));
		if (max > 0 && max < total) {
			const stat = new RegExp(`^${cgroup.cache} (\\d+)`, "m").exec(
				read("stat"),
			);
			return (Number(read(cgroup.used)) - Number(stat?.[1] ?? 0)) / max;
		}
	}
	return 1 - (Number(/MemAvailable:\s*(\d+)/.exec(info)?.[1]) * 1024) / total;
}
type Instance = {
	readonly busy: boolean;
	lastUse: number;
	close: (idle?: boolean) => Promise<void>;
};
export type Eviction = { grace: number; usage: () => number };
/** Only idle instances may be retired. Reopening waits for their final writes. */
export class ProjectPool<T extends Instance> {
	private active = new Map<string, T>();
	private retiring = new Map<string, Promise<void>>();
	private timer: ReturnType<typeof setInterval> | undefined;
	private closed = false;
	private pressure = false;
	private policy: Eviction;
	constructor(policy: Eviction = { grace: 20_000, usage: memoryUsage }) {
		this.policy = policy;
	}
	start(report: (error: unknown) => void) {
		this.timer = setInterval(() => void this.sweep().catch(report), 1000);
	}
	get(path: string) {
		return this.active.get(pathKey(path));
	}
	async acquire(path: string, create: () => T) {
		path = pathKey(path);
		const closing = this.retiring.get(path);
		if (closing) await closing;
		if (this.closed) return;
		const current = this.active.get(path) ?? create();
		this.active.set(path, current);
		current.lastUse = performance.now();
		return current;
	}
	/** Flush the last edits before a move or eviction. Never interrupt a live client or job. */
	async retire(path: string) {
		path = pathKey(path);
		const pending = this.retiring.get(path);
		if (pending) return pending;
		const item = this.active.get(path);
		if (!item || item.busy) return;
		this.active.delete(path);
		const closing = item
			.close(true)
			.catch((error) => {
				this.active.set(path, item);
				throw error;
			})
			.finally(() => this.retiring.delete(path));
		this.retiring.set(path, closing);
		await closing;
	}
	async sweep() {
		if (this.closed || this.retiring.size || !this.active.size) return;
		const { usage, grace } = this.policy;
		this.pressure = usage() >= (this.pressure ? 0.7 : 0.8);
		const order = [...this.active].sort(
			([, a], [, b]) => a.lastUse - b.lastUse,
		);
		for (const [path, item] of order) {
			if (this.closed || this.active.get(path) !== item) continue;
			if (!this.pressure && performance.now() - item.lastUse < grace) continue;
			await this.retire(path);
			if (this.pressure && usage() < 0.7) this.pressure = false;
		}
	}
	async close() {
		this.closed = true;
		clearInterval(this.timer);
		if (windows) {
			const results = await Promise.allSettled([
				...this.retiring.values(),
				...Array.from(this.active, async ([path, item]) => {
					await item.close();
					this.active.delete(path);
				}),
			]);
			const errors = results.flatMap((r) =>
				r.status === "rejected" ? [r.reason] : [],
			);
			if (errors.length) throw new AggregateError(errors, "项目关闭失败");
			return;
		}
		await Promise.all([
			...this.retiring.values(),
			...Array.from(this.active.values(), (i) => i.close()),
		]);
		this.active.clear();
	}
}
