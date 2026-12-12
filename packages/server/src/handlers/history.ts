import type { Handlers } from "@leaf/protocol";
import type { HistoryService } from "../services/history.ts";
export function historyHandlers(service: HistoryService) {
	return {
		"history.init": () => service.init(),
		"history.list": (params) => service.list(params),
		"history.diff": (params) => service.diff(params),
		"history.createMilestone": (params) => service.createMilestone(params),
		"history.restore": (params) => service.restore(params),
	} satisfies Pick<Handlers, Extract<keyof Handlers, `history.${string}`>>;
}
