import type { TexClient, TexDownload, TexProgress } from "@leaf/protocol";
import { useEffect, useState } from "react";

export function size(bytes: number) {
	if (bytes < 1000) return `${bytes} B`;
	if (bytes < 1e6) return `${(bytes / 1000).toFixed(1)} KB`;
	return `${(bytes / 1e6).toFixed(1)} MB`;
}

export function total(items: TexDownload[]) {
	return items.reduce((sum, item) => sum + item.bytes, 0);
}

export function percent(item?: Pick<TexProgress, "bytes" | "received">) {
	return item?.bytes ? Math.floor((100 * item.received) / item.bytes) : 0;
}

export function useDownloads(client: TexClient, busy: boolean) {
	const [items, set] = useState<TexProgress[]>([]);
	useEffect(() => {
		if (!busy) return;
		const controller = new AbortController();
		let timer: number;
		async function read() {
			try {
				const items = await client.downloads(controller.signal);
				if (!controller.signal.aborted) set(items);
			} catch {
				// The install request reports download failures.
			}
			if (!controller.signal.aborted) timer = window.setTimeout(read, 300);
		}
		void read();
		return () => {
			controller.abort();
			window.clearTimeout(timer);
		};
	}, [client, busy]);
	return items;
}
