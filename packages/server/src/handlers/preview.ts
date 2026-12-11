import type { Handlers } from "@leaf/protocol";
import type { PreviewService } from "../services/preview.ts";
export function previewHandlers(service: PreviewService, client: symbol) {
	return {
		"preview.current": () => service.current,
		"preview.setEngine": ({ engine }) => {
			service.setEngine(engine);
			return {};
		},
		"preview.setScale": ({ scale }) => {
			service.setScale(client, scale);
			return {};
		},
	} satisfies Pick<
		Handlers,
		"preview.current" | "preview.setEngine" | "preview.setScale"
	>;
}
