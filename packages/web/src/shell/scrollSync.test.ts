import { expect, test } from "vitest";
import { scrollSync } from "./scrollSync.ts";

function panel(extent: number) {
	const clientHeight = 400;
	return { clientHeight, scrollHeight: clientHeight + extent, scrollTop: 0 };
}

function setup(leftRange: number, rightRange: number, locked = true) {
	const left = panel(leftRange),
		right = panel(rightRange);
	const sync = scrollSync(
		[{ id: "pair", left, right }],
		new Set(locked ? ["pair"] : []),
		new Map(),
	);
	const scroll = (source: typeof left, top: number, alt = false) => {
		source.scrollTop = top;
		sync.scroll(source, alt);
	};
	return { left, right, scroll, refresh: sync.refresh };
}

test("match the fraction of the scrollable range in either direction", () => {
	const { left, right, scroll } = setup(400, 1600);
	scroll(left, 100);
	expect(right.scrollTop).toBe(400);
	scroll(right, 1200);
	expect(left.scrollTop).toBe(300);
	scroll(left, 400);
	expect(right.scrollTop).toBe(1600);
	scroll(right, 0);
	expect(left.scrollTop).toBe(0);
});

test("equal ranges move together, Alt temporarily links an unlocked pair", () => {
	const { left, right, scroll } = setup(600, 600, false);
	scroll(left, 120);
	expect(right.scrollTop).toBe(0);
	scroll(left, 180, true);
	expect(right.scrollTop).toBe(180);
	scroll(right, 200);
	expect(left.scrollTop).toBe(180);
});

test("preserve a manual alignment in both directions and at the endpoints", () => {
	const { left, right, scroll } = setup(400, 1200);
	scroll(left, 100);
	scroll(right, 600, true);
	expect(left.scrollTop).toBe(100);
	scroll(left, 250);
	expect(right.scrollTop).toBe(900);
	scroll(left, 400);
	expect(right.scrollTop).toBe(1200);
	scroll(right, 600);
	expect(left.scrollTop).toBe(100);
	scroll(right, 300);
	expect(left.scrollTop).toBe(50);
	scroll(right, 0);
	expect(left.scrollTop).toBe(0);
	scroll(left, 100);
	expect(right.scrollTop).toBe(600);
});

test("one side can be aligned at an edge without losing the other endpoint", () => {
	const { left, right, scroll } = setup(200, 400);
	scroll(right, 100, true);
	scroll(left, 100);
	expect(right.scrollTop).toBe(250);
	scroll(left, 200);
	expect(right.scrollTop).toBe(400);
	scroll(left, 0);
	expect(right.scrollTop).toBe(0);
});

test("propagate the original fraction through rounded scroll positions without bounce", () => {
	const left = panel(1000),
		middle = panel(3),
		right = panel(500);
	let pixel = 0;
	Object.defineProperty(middle, "scrollTop", {
		get: () => pixel,
		set: (value: number) => {
			pixel = Math.round(value);
		},
	});
	const sync = scrollSync(
		[
			{ id: "a", left, right: middle },
			{ id: "b", left: middle, right },
		],
		new Set(["a", "b"]),
		new Map(),
	);
	left.scrollTop = 800;
	sync.scroll(left, false);
	expect(middle.scrollTop).toBe(2);
	expect(right.scrollTop).toBe(400);
	sync.scroll(middle, false);
	expect(left.scrollTop).toBe(800);
});

test("reapply the driver's fraction after measuring wrapped lines", () => {
	const { left, right, scroll, refresh } = setup(400, 1200);
	scroll(left, 200);
	left.scrollHeight += 100;
	refresh();
	expect(right.scrollTop).toBe(480);
	scroll(right, 1200);
	left.scrollHeight += 100;
	refresh();
	expect(left.scrollTop).toBe(600);
});

test("a panel without overflow cannot reset the other panel", () => {
	const { left, right, scroll } = setup(0, 600);
	scroll(right, 240);
	scroll(left, -12);
	expect(right.scrollTop).toBe(240);
});
