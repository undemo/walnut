import { LeafError } from "@leaf/protocol";

export function pending() {
	return new LeafError("sync_pending", "预览更新中，请在新页面上重试");
}

async function until<T>(
	next: () => Promise<void>,
	remaining: () => number,
	read: (remaining: () => number) => Promise<T | undefined>,
) {
	for (;;) {
		remaining();
		const published = next();
		const result = await read(remaining);
		remaining();
		if (result !== undefined) return result;
		await published;
	}
}

/** Subscribe before reading a page so publication during native IO cannot be lost. */
export class PageChanges {
	private readers = new Set<{ wake: () => void; cancel: () => void }>();
	published() {
		for (const reader of this.readers) reader.wake();
	}
	invalidate() {
		for (const reader of this.readers) reader.cancel();
	}
	async wait<T>(read: (remaining: () => number) => Promise<T | undefined>) {
		const deadline = performance.now() + 140;
		let event = Promise.withResolvers<void>();
		const wake = () => {
			event.resolve();
			event = Promise.withResolvers<void>();
		};
		const expired = Promise.withResolvers<never>();
		const reader = { wake, cancel: () => expired.reject(pending()) };
		this.readers.add(reader);
		const timer = setTimeout(
			reader.cancel,
			Math.ceil(deadline - performance.now()),
		);
		let done = false;
		const remaining = () => {
			const ms = Math.ceil(deadline - performance.now());
			if (done || ms <= 0) throw pending();
			return ms;
		};
		try {
			return await Promise.race([
				expired.promise,
				until(() => event.promise, remaining, read),
			]);
		} finally {
			done = true;
			clearTimeout(timer);
			this.readers.delete(reader);
			wake();
		}
	}
}
