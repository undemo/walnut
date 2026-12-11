import type { Workspace } from "../workspace/workspace.ts";
export function fsHandlers(workspace: Workspace) {
	return { "fs.list": () => workspace.list() };
}
