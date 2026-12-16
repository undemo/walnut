import { expect, test } from "vitest";
import { interpolate } from "../bilingual-editor.ts";
import { isLocked, type Paragraphs, scrollSync } from "./scrollSync.ts";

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

function bilingual() {
	const original = panel(1000);
	const shadow = panel(1200);
	const paragraphs: Paragraphs = {
		original,
		offset(source, click) {
			if (click !== undefined) return click;
			return source === original
				? interpolate(
						[
							[200, 600],
							[1000, 1200],
						],
						source.scrollTop,
					)
				: interpolate(
						[
							[600, 200],
							[1200, 1000],
						],
						source.scrollTop,
					);
		},
	};
	const link = { id: "paper", left: shadow, right: original, paragraphs };
	const toggles = new Set<string>();
	const sync = scrollSync([link], toggles, new Map());
	return { original, shadow, link, toggles, sync };
}

test("start at the matching paragraph and only follow the most recent input", () => {
	const { original, shadow, link, toggles, sync } = bilingual();
	expect(isLocked(link, toggles)).toBe(true);
	original.scrollTop = 200;
	sync.refresh();
	expect(shadow.scrollTop).toBe(600);
	shadow.scrollTop = 612;
	sync.scroll(shadow, false);
	expect(original.scrollTop).toBe(200);
	sync.intent(shadow, false);
	shadow.scrollTop = 900;
	sync.scroll(shadow, false);
	expect(original.scrollTop).toBe(600);
	sync.intent(original, false, 335);
	expect(shadow.scrollTop).toBe(335);
});

test("inverting or unlocking does not replace paragraph anchors with a manual ratio", () => {
	const { original, shadow, link, toggles, sync } = bilingual();
	original.scrollTop = 150;
	sync.scroll(original, true);
	expect(shadow.scrollTop).toBe(0);
	original.scrollTop = 200;
	sync.scroll(original, false);
	expect(shadow.scrollTop).toBe(600);
	toggles.add(link.id);
	original.scrollTop = 400;
	sync.scroll(original, false);
	expect(shadow.scrollTop).toBe(600);
	original.scrollTop = 600;
	sync.scroll(original, true);
	expect(shadow.scrollTop).toBe(900);
	toggles.clear();
	original.scrollTop = 100;
	sync.scroll(original, false);
	expect(shadow.scrollTop).toBe(300);
});

test("a neighboring PDF follows its own proportional lock", () => {
	const { original, shadow, link, toggles } = bilingual();
	const pdf = panel(2000);
	const ordinary = { id: "pdf", left: original, right: pdf };
	const sync = scrollSync([link, ordinary], toggles, new Map());
	sync.intent(shadow, false);
	shadow.scrollTop = 600;
	sync.scroll(shadow, false);
	expect(original.scrollTop).toBe(200);
	expect(pdf.scrollTop).toBe(0);
	toggles.add("pdf");
	sync.refresh();
	expect(pdf.scrollTop).toBe(400);
	pdf.scrollTop = 1200;
	sync.scroll(pdf, false);
	expect(original.scrollTop).toBe(600);
	expect(shadow.scrollTop).toBe(900);
});
