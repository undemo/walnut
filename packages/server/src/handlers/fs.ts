import type { Handlers } from "@leaf/protocol";
import type { FileService } from "../services/files.ts";
import type { Workspace } from "../workspace/workspace.ts";
export function fsHandlers(workspace: Workspace, files: FileService) {
	return {
		"fs.list": () => workspace.tree(),
		"fs.create": (p) => files.create(p),
		"fs.rename": async ({ from, to }) => {
			await files.change(from, to);
			return {};
		},
		"fs.delete": ({ path }) => files.change(path),
	} satisfies Pick<Handlers, Extract<keyof Handlers, `fs.${string}`>>;
}
