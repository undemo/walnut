import { z } from "zod";
import { HttpClient } from "./http.ts";

export const texName = z
	.string()
	.regex(/^[\w+.-]+$/)
	.max(160);
export const texCategory = z.enum([
	"fonts",
	"packages",
	"bibliography",
	"other",
]);
export type TexCategory = z.infer<typeof texCategory>;
export const texDownload = z.object({
	name: texName,
	bytes: z.int().nonnegative(),
});
export type TexDownload = z.infer<typeof texDownload>;
const progress = texDownload.extend({ received: z.int().nonnegative() });
export type TexProgress = z.infer<typeof progress>;
const item = texDownload.extend({
	description: z.string(),
	english: z.string().optional(),
	category: texCategory,
	installed: z.boolean(),
});
export type TexItem = z.infer<typeof item>;
export const texDecision = z.strictObject({
	id: z.uuid(),
	choice: z.enum(["download", "system", "retry", "cancel"]),
});
export type TexDecision = z.infer<typeof texDecision>;
export const texState = z.object({
	issue: z
		.object({
			id: z.uuid(),
			kind: z.enum(["large", "commercial", "offline", "damaged", "failed"]),
			items: texDownload.array(),
			label: z.string(),
			category: z.string(),
			installing: z.boolean().optional(),
			font: z.string().optional(),
			system: z.string().optional(),
		})
		.optional(),
	translationHints: texDownload
		.extend({ index: z.int().nonnegative() })
		.array()
		.optional(),
	hints: texDownload.extend({ index: z.int().nonnegative() }).array(),
	prefetch: progress.array(),
});
export type TexState = z.infer<typeof texState>;
export const installTex = z.strictObject({ name: texName });
export const removeTex = z.strictObject({
	name: texName.optional(),
	confirmation: z.hash("sha256").optional(),
});
const removal = z.object({
	projects: z.string().array(),
	confirmation: z.string().optional(),
});
export type TexRemoval = z.infer<typeof removal>;

/** Resource settings are shared by the library and individual editors. */
export class TexClient extends HttpClient {
	constructor(address: URL) {
		super(address, "/tex");
	}
	async list(category?: TexCategory, signal?: AbortSignal) {
		const url = this.url("");
		if (category) url.searchParams.set("category", category);
		const response = await fetch(url, { signal: signal ?? null });
		if (!response.ok) throw Error(await response.text());
		return item.array().parse(await response.json());
	}
	async downloads(signal?: AbortSignal) {
		return progress
			.array()
			.parse(await this.request("/downloads", { signal: signal ?? null }));
	}
	private post(path: string, data: unknown) {
		return this.request(path, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(data),
		});
	}
	async install(name: string) {
		await this.post("/install", { name });
	}
	async remove(name?: string, confirmation?: string) {
		return removal.parse(await this.post("/remove", { name, confirmation }));
	}
}
