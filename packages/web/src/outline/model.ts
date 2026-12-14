import { LeafError, type Result } from "@leaf/protocol";
import { useEffect } from "react";
import { useStore } from "zustand";
import type { WorkspaceView } from "../store.ts";

export type Heading = Result<"project.outline">["items"][number];

function observeOutline(ws: WorkspaceView) {
	let request: AbortController | undefined;
	let timer: ReturnType<typeof setTimeout>;
	async function load() {
		request = new AbortController();
		const { signal } = request;
		try {
			const outline = await ws.rpc.call("project.outline", {}, signal);
			if (!signal.aborted) ws.store.setState({ outline });
		} catch (e) {
			if (signal.aborted) return;
			if (e instanceof LeafError && e.code === "version_conflict") refresh();
			else ws.fault(e);
		}
	}
	function cancel() {
		request?.abort();
		clearTimeout(timer);
	}
	function refresh() {
		cancel();
		timer = setTimeout(load, 120);
	}
	const off = [
		ws.rpc.on("doc.updates", refresh),
		ws.rpc.on("fs.changed", refresh),
		ws.rpc.on("bilingual.changed", refresh),
	];
	void load();
	return () => {
		cancel();
		for (const stop of off) stop();
	};
}

export function useBlocks(ws: WorkspaceView) {
	useEffect(() => observeOutline(ws), [ws]);
	const doc = useStore(ws.store, (s) => s.active);
	const version = useStore(ws.store, (s) => s.currentVersion);

	useEffect(() => {
		if (!doc?.path.endsWith(".tex")) return;
		const abort = new AbortController();
		const id = setTimeout(() => {
			if (!doc.synced) return;
			void ws.rpc
				.call(
					"doc.blocks",
					{ path: doc.path, version: doc.version },
					abort.signal,
				)
				.then((r) => {
					if (!abort.signal.aborted && doc.synced && r.version === doc.version)
						ws.store.setState({ blocks: r.blocks });
				})
				.catch((e) => {
					if (!abort.signal.aborted && doc.synced && doc.version === version)
						ws.fault(e);
				});
		}, 120);
		return () => {
			clearTimeout(id);
			abort.abort();
		};
	}, [ws, doc, version]);
}
export function useOutline(ws: WorkspaceView) {
	const items = useStore(ws.store, (s) => s.outline.items);
	const dual = useStore(ws.bilingual.state, (s) => s.shown);
	function jump(h: Heading) {
		ws.locations.heading(h);
	}
	return { items, jump, dual };
}
