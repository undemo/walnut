import type {
	AgentAnchor,
	Block,
	FilePath,
	Patch,
	PreviewFrame,
} from "@leaf/protocol";

/** A block and the exact source slice from the same workspace version. */
export type SourceBlock = Pick<Block, "id" | "path" | "kind" | "parent"> & {
	text: string;
	paired?: { id: Block["id"]; text: string };
};

/** A selected span or an excerpt of a block already read this turn. */
export type SelectionTarget = {
	anchor: AgentAnchor;
	before: string;
	paired?: SourceBlock["paired"];
};
export type Target = SelectionTarget | { block: SourceBlock; quote?: string };

export type ImageInfo = {
	format: string;
	width: number;
	height: number;
	unit: "px" | "pt";
	bytes: number;
};
export type AttachedFile = { path: FilePath } & Partial<ImageInfo>;
export interface ProjectFiles {
	list(path: FilePath | ""): { path: FilePath; kind: "file" | "directory" }[];
	text(path: FilePath): string;
	view(
		path: FilePath,
		signal?: AbortSignal,
	): Promise<{ width: number; height: number; data: string; mimeType: string }>;
	image(path: FilePath, signal?: AbortSignal): Promise<ImageInfo>;
}
/** Only public project files and explicit proposals are available to the model. */
export interface WorkspacePort {
	files: ProjectFiles;
	pdf?: {
		page: number;
		translated: boolean;
		view(
			page: number,
			image: boolean,
			signal?: AbortSignal,
		): Promise<{
			items: {
				id?: Block["id"];
				path: FilePath;
				kind: Block["kind"];
				line: number;
				text: string;
			}[];
			data?: string;
			notice?: string;
		}>;
	};
	blocks(signal?: AbortSignal): Promise<SourceBlock[]>;
	current(): Pick<PreviewFrame, "revision" | "stage" | "diagnostics"> | null;
	propose(
		target: Target,
		edit: Pick<Patch, "after" | "rationale"> & { zh?: string | undefined },
		signal?: AbortSignal,
	): Promise<Patch["id"]>;
}
