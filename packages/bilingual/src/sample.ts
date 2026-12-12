import { blockId, filePath } from "@leaf/protocol";
import type { Segment } from "./alignment.ts";

export function sample(n: number, text: string, from = 0): Segment {
	const id = blockId.parse(`b_${String(n).padStart(26, "0")}`);
	return {
		id,
		text,
		range: { from, to: from + text.length },
		path: filePath.parse("main.tex"),
		kind: "paragraph",
		copy: false,
	};
}
