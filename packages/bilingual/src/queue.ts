type Task = {
	key: string;
	start: () => Promise<void>;
	cancel: () => void;
	batch: boolean;
};

/** Debounce by identity and reserve the third request slot for interactive work. */
export class TranslationQueue {
	private latest = new Map<string, Task>();
	private ready = new Set<Task>();
	private running = 0;
	private batches = 0;
	get busy() {
		return this.latest.size > 0 || this.running > 0;
	}
	cancel(key: string) {
		const task = this.latest.get(key);
		if (!task) return;
		this.latest.delete(key);
		this.ready.delete(task);
		task.cancel();
	}
	clear() {
		for (const key of this.latest.keys()) this.cancel(key);
	}
	schedule<T>(
		key: string,
		run: (signal: AbortSignal) => Promise<T>,
		mode: "edit" | "manual" | "batch" = "edit",
	) {
		this.cancel(key);
		const controller = new AbortController();
		const { resolve, reject, promise } = Promise.withResolvers<T | undefined>();
		const task: Task = {
			key,
			batch: mode === "batch",
			cancel: () => {
				clearTimeout(timer);
				controller.abort();
				resolve(undefined);
			},
			start: async () => {
				try {
					const result = await run(controller.signal);
					if (!controller.signal.aborted) resolve(result);
				} catch (error) {
					reject(error);
				}
			},
		};
		this.latest.set(key, task);
		const timer = setTimeout(
			() => {
				this.ready.add(task);
				this.drain();
			},
			mode === "edit" ? 400 : 0,
		);
		return promise;
	}
	private drain() {
		while (this.running < 3) {
			const next =
				Array.from(this.ready).find((t) => !t.batch) ??
				this.ready.values().next().value;
			if (!next || (next.batch && this.batches === 2)) return;
			this.ready.delete(next);
			this.running++;
			if (next.batch) this.batches++;
			void next.start().finally(() => {
				this.running--;
				if (next.batch) this.batches--;
				if (this.latest.get(next.key) === next) this.latest.delete(next.key);
				this.drain();
			});
		}
	}
}
