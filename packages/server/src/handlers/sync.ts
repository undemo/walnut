import type { Handlers } from "@leaf/protocol";
import type { SyncService } from "../services/sync.ts";
import type { Workspace } from "../workspace/workspace.ts";
export function syncHandlers(sync: SyncService, workspace: Workspace) {
	return {
		"doc.blocks": (p) => sync.blocks(p),
		"sync.forward": (p) => sync.forward(p),
		"sync.backward": (p) => sync.backward(p),
		"sync.resolveSelection": (p) => sync.resolveSelection(p),
		"sync.resolveAnchor": (p) => workspace.resolve(p.anchor),
	} satisfies Pick<
		Handlers,
		"doc.blocks" | Extract<keyof Handlers, `sync.${string}`>
	>;
}
