import type { Handlers } from "@leaf/protocol";
import type { BilingualService } from "../services/bilingual/service.ts";
import type { Workspace } from "../workspace/workspace.ts";
export function docHandlers(workspace: Workspace, bilingual: BilingualService) {
	return {
		"doc.open": async ({ path }) => {
			if (path.startsWith(".")) await bilingual.registered(path);
			return workspace.open(path);
		},
		"doc.save": async ({ path }) => {
			if (path.startsWith(".")) await bilingual.registered(path);
			return workspace.save(path);
		},
		"doc.push": async (params) => {
			if (params.path.startsWith(".")) await bilingual.registered(params.path);
			return workspace.apply("user", params);
		},
	} satisfies Pick<Handlers, "doc.open" | "doc.push" | "doc.save">;
}
