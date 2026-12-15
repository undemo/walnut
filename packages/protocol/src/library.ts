import { z } from "zod";
import { modelList } from "./agent.ts";
import { filePath, texPath } from "./domain.ts";
import { HttpClient } from "./http.ts";
import { texDownload } from "./tex.ts";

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
const entries = z.object({ entries: texPath.array() });
const draft = z.object({ id: z.uuid(), items: texDownload.array() });
export type ZipDraft = z.infer<typeof draft>;

/** Navigate and manage a library without opening an editor connection. */
export class LibraryClient extends HttpClient {
	constructor(address: URL) {
		super(address, "/projects");
		this.home.searchParams.set("library", "1");
	}
	projectUrl(id: ProjectId) {
		const url = new URL(this.home);
		url.searchParams.set("project", id);
		return url;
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
	async delete(id: ProjectId) {
		await this.request(`/${id}`, { method: "DELETE" });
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
	private async uploadZip(
		name: string | null,
		file: Blob,
		entry: string,
		signal?: AbortSignal,
	) {
		const url = this.url("/zip");
		if (name !== null) url.searchParams.set("name", name);
		if (entry) url.searchParams.set("entry", entry);
		const response = await fetch(url, {
			method: "POST",
			body: file,
			headers: { "Content-Type": "application/octet-stream" },
			signal: signal ?? null,
		});
		if (!response.ok) throw new Error(await response.text());
		return response.json();
	}
	async importZip(
		name: string,
		file: Blob,
		entry: string,
		signal?: AbortSignal,
	) {
		return z
			.union([project, entries])
			.parse(await this.uploadZip(name, file, entry, signal));
	}
	async inspectZip(file: Blob, entry: string, signal?: AbortSignal) {
		return z
			.union([draft, entries])
			.parse(await this.uploadZip(null, file, entry, signal));
	}
	async createZip(name: string, id: string) {
		const url = this.url("/zip");
		url.searchParams.set("id", id);
		const response = await fetch(url, {
			method: "PUT",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ name }),
		});
		if (!response.ok) throw Error(await response.text());
		return project.parse(await response.json());
	}
	async discardZip(id: string) {
		const url = this.url("/zip");
		url.searchParams.set("id", id);
		const response = await fetch(url, { method: "DELETE" });
		if (!response.ok) throw Error(await response.text());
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
