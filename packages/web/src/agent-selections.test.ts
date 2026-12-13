import { blockId, filePath, type Selection } from "@leaf/protocol";
import { expect, test, vi } from "vitest";
import { AgentSelections } from "./agent-selections.ts";

function item(quote: string): Selection {
	const path = filePath.parse("study.tex");
	return {
		path,
		version: 0,
		range: { from: 0, to: quote.length },
		lineRange: { from: 1, to: 1 },
		confidence: 1,
		anchor: {
			path,
			quote,
			blockId: blockId.parse("b_00000000000000000000000000"),
			prefix: "",
			suffix: "",
		},
	};
}
test("only the latest selection follows, pinned cards survive replacement", () => {
	const selections = new AgentSelections({ call: vi.fn() });
	const cards = () => selections.state.getState().cards;
	const ticket = selections.cancel();
	selections.pdf([item("一")], ticket);
	selections.pdf([item("一")], ticket, true);
	selections.pdf([item("二")], selections.cancel());
	selections.pdf([item("三")], selections.cancel());
	selections.pdf([item("过期")], ticket);
	expect(cards().map((c) => c.summary)).toEqual(["一", "三"]);
	const pinned = cards()[0];
	if (!pinned) throw Error("missing card");
	selections.remove([pinned]);
	expect(cards().map((c) => c.summary)).toEqual(["三"]);
	selections.remove(cards());
	expect(cards()).toEqual([]);
});
test("combined cards cannot exceed either attachment limit", () => {
	const selections = new AgentSelections({ call: vi.fn() });
	const state = selections.state.getState;
	selections.pdf(
		Array.from({ length: 7 }, (_, i) => item(String(i))),
		selections.cancel(),
		true,
	);
	selections.pdf([item("a"), item("b")], selections.cancel());
	expect(state().error).toContain("8");
	selections.pdf([item("一".repeat(4090))], selections.cancel());
	expect(state().error).toContain("4096");
	expect(state().cards).toHaveLength(1);
	selections.pdf([item("一".repeat(4089))], selections.cancel());
	expect(state().cards).toHaveLength(2);
	expect(state().error).toBe("");
});

test("file cards deduplicate, share the block budget and follow a move", () => {
	const selections = new AgentSelections({ call: vi.fn() });
	const from = filePath.parse("a.png"),
		to = filePath.parse("b.png");
	selections.file(from);
	selections.file(from);
	const state = selections.state.getState;
	expect(state().cards).toHaveLength(1);
	selections.pdf(
		Array.from({ length: 8 }, () => item("a")),
		selections.cancel(),
	);
	expect(state().error).toContain("8");
	selections.changed({
		removed: [from],
		added: [to],
		modified: [],
		moved: [{ from, to }],
	});
	expect(state().cards[0]?.file).toBe(to);
	selections.changed({ removed: [to], added: [], modified: [] });
	expect(state().cards).toEqual([]);
});
