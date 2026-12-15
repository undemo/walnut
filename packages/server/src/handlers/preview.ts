import type { Handlers } from "@leaf/protocol";
import type { PreviewService } from "../services/preview.ts";
export function previewHandlers(
	current: () => PreviewService,
	select: (translated: boolean) => PreviewService,
	client: symbol,
) {
	return {
		"preview.current": () => current().current,
		"preview.select": ({ translated }) => select(translated).current,
		"preview.position": (point) => {
			current().remember(point);
			return {};
		},
		"preview.setEngine": ({ engine }) => {
			current().setEngine(engine);
			return {};
		},
		"preview.setScale": ({ scale }) => {
			current().setScale(client, scale);
			return {};
		},
	} satisfies Pick<Handlers, `preview.${string}` & keyof Handlers>;
}
