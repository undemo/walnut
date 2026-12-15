import { type Handlers, LeafError } from "@leaf/protocol";
import type { BilingualService } from "../services/bilingual/service.ts";
import type { HistoryService } from "../services/history.ts";
import { outline } from "../services/outline.ts";
import { matchesRoot } from "../workspace/paths.ts";
import type { Workspace } from "../workspace/workspace.ts";
export function projectHandlers(
	workspace: Workspace,
	history: HistoryService,
	bilingual: BilingualService,
) {
	return {
		"project.outline": () => outline(workspace, bilingual),
		"project.open": async ({ root }) => {
			if (root !== "." && !matchesRoot(workspace.root, root))
				throw new LeafError("path_outside_project", "只能打开启动时指定的项目");
			return {
				repository: await history.status(),
				mainFile: workspace.mainFile,
				files: workspace.tree(),
			};
		},
	} satisfies Pick<Handlers, "project.open" | "project.outline">;
}
