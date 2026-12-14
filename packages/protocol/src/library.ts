import { z } from "zod";
import { modelList } from "./agent.ts";
import { filePath, texPath } from "./domain.ts";

export const projectId = z
	.string()
	.regex(/^[a-f0-9]{32}$/)
	.brand<"ProjectId">();
export type ProjectId = z.infer<typeof projectId>;
export const tagColor = z.enum([
	"red",
	"orange",
	"yellow",
	"green",
	"blue",
	"purple",
]);
export type TagColor = z.infer<typeof tagColor>;
export const labelId = z.union([tagColor, z.uuid()]);
export const labelName = z.string().trim().min(1).max(24);
export const labelFields = z.object({
	name: labelName,
	color: tagColor.or(z.string().regex(/^#[\da-f]{6}$/i)),
});
export const libraryLabel = labelFields.extend({ id: labelId });
export type LibraryLabel = z.infer<typeof libraryLabel>;
export const labelChange = z.discriminatedUnion("kind", [
	z.object({
		kind: z.literal("init"),
		legacy: z.partialRecord(tagColor, labelName).optional(),
	}),
	labelFields.extend({ kind: z.literal("save"), id: labelId.optional() }),
	z.object({ kind: z.literal("delete"), id: labelId }),
]);
export type LabelChange = z.infer<typeof labelChange>;
export const projectTags = labelId
	.array()
	.refine((tags) => new Set(tags).size === tags.length);
export const projectTemplate = z.enum(["blank", "en-ieee", "zh-thesis", "zip"]);
export const projectName = z
	.string()
	.trim()
	.max(80)
	.refine((name) => !name.includes("/") && filePath.safeParse(name).success);
const project = z.object({
	id: projectId,
	name: z.string(),
	modified: z.number(),
	bilingual: z.boolean(),
	tags: projectTags,
	template: projectTemplate.optional(),
});
export type LibraryProject = z.infer<typeof project>;

/** Navigate and manage a library without opening an editor connection. */
export class LibraryClient {
	readonly home: URL;
	constructor(address: URL) {
		this.home = new URL("/", address);
		this.home.searchParams.set(
			"token",
			address.searchParams.get("token") ?? "",
		);
		this.home.searchParams.set("library", "1");
	}
	projectUrl(id: ProjectId) {
		const url = new URL(this.home);
		url.searchParams.set("project", id);
		return url;
	}
	private url(path: string) {
		const url = new URL(this.home);
		url.pathname = `/projects${path}`;
		return url;
	}
	private async request(path: string, init: RequestInit) {
		const response = await fetch(this.url(path), init);
		if (!response.ok) throw new Error(await response.text());
		return response.json();
	}
	private put(path: string, data: unknown) {
		return this.request(path, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(data),
		});
	}
	async models(signal?: AbortSignal) {
		return modelList.parse(
			await this.request("/models", { signal: signal ?? null }),
		).models;
	}
	async list(signal?: AbortSignal) {
		return project
			.array()
			.parse(await this.request("", { signal: signal ?? null }));
	}
	async labels(change: LabelChange) {
		return libraryLabel.array().parse(await this.put("/labels", change));
	}
	async rename(id: ProjectId, name: string) {
		return project.parse(await this.put(`/${id}/name`, { name }));
	}
	async create(name: string) {
		return project.parse(
			await this.request("", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify({ name }),
			}),
		);
	}
	async importZip(
		name: string,
		file: Blob,
		entry: string,
		signal?: AbortSignal,
	) {
		const url = this.url("/zip");
		url.searchParams.set("name", name);
		if (entry) url.searchParams.set("entry", entry);
		const response = await fetch(url, {
			method: "POST",
			body: file,
			headers: { "Content-Type": "application/octet-stream" },
			signal: signal ?? null,
		});
		if (!response.ok) throw new Error(await response.text());
		return z
			.union([project, z.object({ entries: texPath.array() })])
			.parse(await response.json());
	}
	async tags(id: ProjectId, tags: string[]) {
		return projectTags.parse(await this.put(`/${id}/tags`, tags));
	}
	async cover(id: ProjectId, signal?: AbortSignal) {
		const response = await fetch(this.url(`/${id}/cover`), {
			signal: signal ?? null,
		});
		if (!response.ok) throw new Error("暂无封面");
		return {
			image: await response.blob(),
			pages: z.coerce
				.number()
				.int()
				.positive()
				.parse(response.headers.get("X-Page-Count")),
		};
	}
}
