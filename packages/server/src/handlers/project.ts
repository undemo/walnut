import { resolve } from "node:path";
import { type Handlers, LeafError } from "@leaf/protocol";
import type { HistoryService } from "../services/history.ts";
import type { Workspace } from "../workspace/workspace.ts";
export function projectHandlers(workspace: Workspace, history: HistoryService) {
	return {
		"project.open": async ({ root }) => {
			if (root !== "." && resolve(root) !== workspace.root)
				throw new LeafError("path_outside_project", "只能打开启动时指定的项目");
			return {
				repository: await history.status(),
				mainFile: workspace.mainFile,
				files: workspace.list(),
			};
		},
	} satisfies Pick<Handlers, "project.open">;
}
