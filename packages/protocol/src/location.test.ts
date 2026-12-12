import { expect, it } from "vitest";
import { anchor } from "./location.ts";

it("validates ULIDs and counts source context in Unicode characters", () => {
	const a = {
		path: "chapter.tex",
		blockId: "b_01JF0000000000000000000000",
		prefix: "🙂".repeat(32),
		quote: "岸",
		suffix: "",
	};
	expect(anchor.safeParse(a).success).toBe(true);
	expect(anchor.safeParse({ ...a, suffix: "水".repeat(33) }).success).toBe(
		false,
	);
	expect(
		anchor.safeParse({ ...a, blockId: a.blockId.replace("01", "Z1") }).success,
	).toBe(false);
});
