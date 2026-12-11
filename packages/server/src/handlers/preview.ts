import type { PreviewService } from "../services/preview.ts";
export function previewHandlers(service: PreviewService) {
	return { "preview.current": () => service.current };
}
