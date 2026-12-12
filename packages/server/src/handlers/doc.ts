import type { Handlers } from "@leaf/protocol";
import type { Workspace } from "../workspace/workspace.ts";
export function docHandlers(workspace: Workspace) {
	return {
		"doc.open": ({ path }) => workspace.open(path),
		"doc.save": ({ path }) => workspace.save(path),
		"doc.push": (params) => workspace.apply("user", params),
	} satisfies Pick<Handlers, "doc.open" | "doc.push" | "doc.save">;
}
