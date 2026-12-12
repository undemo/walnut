import type { AgentAnchor, Block, Patch, PreviewFrame } from "@leaf/protocol";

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

/** The model can query indexed TeX and submit a proposal, never apply it. */
export interface WorkspacePort {
	blocks(signal?: AbortSignal): Promise<SourceBlock[]>;
	current(): Pick<PreviewFrame, "revision" | "stage" | "diagnostics"> | null;
	propose(
		target: Target,
		edit: Pick<Patch, "after" | "rationale"> & { zh?: string | undefined },
		signal?: AbortSignal,
	): Promise<Patch["id"]>;
}
