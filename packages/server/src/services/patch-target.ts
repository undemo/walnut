import { randomUUID } from "node:crypto";
import {
	type Patch,
	patchId,
	type Session,
	type TextRange,
} from "@leaf/protocol";
import type { WorkspacePort } from "@leaf/workspace-port";
import type { Workspace } from "../workspace/workspace.ts";
import { targetSpan } from "./agentSource.ts";
import { type Position, pairedEdit } from "./bilingual/agent.ts";
import type { BilingualService } from "./bilingual/service.ts";
import { shadow } from "./bilingual/storage.ts";

export async function agentPatch(
	ws: Workspace,
	bilingual: BilingualService | undefined,
	sessionId: Session["id"],
	target: Parameters<WorkspacePort["propose"]>[0],
	edit: Parameters<WorkspacePort["propose"]>[1],
): Promise<Patch> {
	const span = await targetSpan(ws, target);
	const { zh: _zh, ...anchor } = span.anchor;
	return {
		anchor,
		before: span.before,
		after: edit.after,
		rationale: edit.rationale,
		zh: await pairedEdit(ws, bilingual, span, edit.after, edit.zh),
		origin: "agent",
		id: patchId.parse(randomUUID()),
		sessionId,
		createdAt: Date.now(),
		status: "proposed",
	};
}
function ranges(p: Patch, pos: Position) {
	const result = new Map([[p.anchor.path, pos.range]]);
	if (pos.zh) result.set(shadow(p.anchor.path), pos.zh.range);
	return result;
}
function overlap(a: TextRange, b: TextRange) {
	return (
		(a.from < b.to && b.from < a.to) ||
		(a.from === b.from && (a.from === a.to || b.from === b.to))
	);
}
export function touched(p: Patch, pos: Position) {
	const affected = ranges(p, pos);
	return (other: Patch, loc?: Position) => {
		const path = other.anchor.path;
		if (!loc)
			return (
				affected.has(path) ||
				(other.origin === "agent" && !!other.zh && affected.has(shadow(path)))
			);
		for (const [name, b] of ranges(other, loc)) {
			const a = affected.get(name);
			if (a && overlap(a, b)) return true;
		}
		return false;
	};
}
