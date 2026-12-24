import type { Handlers } from "@leaf/protocol";
import type { BilingualService } from "../services/bilingual/service.ts";

export function bilingualHandlers(service: BilingualService) {
	return {
		"bilingual.configure": ({ retries }) => {
			service.retries = retries;
			return {};
		},
		"bilingual.init": (p) => service.init(p),
		"bilingual.cancel": (p) => service.cancel(p.runId),
		"bilingual.status": (p) => service.status(p.path, p.resume),
		"bilingual.pin": async ({ enBlockId, pinned }) => {
			(await service.find(enBlockId)).pin(enBlockId, pinned);
			return {};
		},
		"bilingual.resolve": (p) => service.resolve(p),
		"bilingual.retranslate": async (p) => {
			const zh = "zhBlockId" in p;
			const id = zh ? p.zhBlockId : p.enBlockId;
			(await service.find(id, true)).request(id, zh ? "zh" : "en");
			return {};
		},
		"bilingual.glossary.get": () => service.glossary.get(),
		"bilingual.glossary.set": (p) => service.glossary.set(p),
	} satisfies Pick<Handlers, Extract<keyof Handlers, `bilingual.${string}`>>;
}
