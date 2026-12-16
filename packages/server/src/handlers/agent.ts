import type { Handlers } from "@leaf/protocol";
import type { AgentService } from "../services/agent.ts";
import { locateBlock, selection } from "../services/agentSource.ts";
import type { PreviewService } from "../services/preview.ts";
import type { Workspace } from "../workspace/workspace.ts";
export function agentHandlers(
	service: AgentService,
	ws: Workspace,
	preview: () => PreviewService,
) {
	async function ready() {
		await service.ready();
		return service;
	}
	return {
		"agent.locateBlock": ({ id }) => locateBlock(ws, id),
		"agent.selection": (p) => selection(ws, p, service.patches.bilingual),
		"agent.quota": async ({ provider }) => ({
			quota: await service.accounts.quota(provider),
		}),
		"agent.listModels": () => service.models(),
		"agent.listSessions": async () => (await ready()).list(),
		"agent.getSession": async (p) =>
			(await ready()).get(p.sessionId).snapshot(),
		"agent.createSession": (p) => service.create(p),
		"agent.configure": async (p) => (await ready()).configure(p),
		"agent.storeImage": async ({ sessionId, data }) => ({
			id: await (await ready()).get(sessionId).storeImage(data),
		}),
		"agent.getImage": async ({ sessionId, id }) => ({
			data: await (await ready()).get(sessionId).image(id),
		}),
		"agent.prompt": async (p) => (await ready()).prompt(p, preview()),
		"agent.abort": async (p) => (await ready()).abort(p),
		"patch.list": async (p) => (await ready()).patches.list(p),
		"patch.accept": async (p) => (await ready()).patches.accept(p.id),
		"patch.reject": async (p) => (await ready()).patches.reject(p.id),
		"patch.acceptAll": async (p) => (await ready()).patches.acceptAll(p),
	} satisfies Pick<
		Handlers,
		Extract<keyof Handlers, `agent.${string}` | `patch.${string}`>
	>;
}
