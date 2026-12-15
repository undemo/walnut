import { randomUUID } from "node:crypto";
import { existsSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { setTimeout } from "node:timers/promises";
import { LeafError } from "@leaf/protocol";

/** Only the launcher's private mount is shared with the macOS trash helper. */
export async function removeProject(path: string) {
	const bridge = process.env.WALNUT_TRASH;
	if (!bridge) return rmSync(path, { recursive: true });
	const request = join(bridge, randomUUID());
	writeFileSync(request, basename(path));
	renameSync(request, `${request}.request`);
	for (let i = 0; i < 100; i++) {
		await setTimeout(100);
		if (!existsSync(`${request}.request`)) {
			if (!existsSync(path)) return;
			break;
		}
	}
	rmSync(`${request}.request`, { force: true });
	throw new LeafError("file_unavailable", "无法移到废纸篓");
}
