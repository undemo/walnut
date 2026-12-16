import type { NativePacket } from "@leaf/native";
import { expect, it, vi } from "vitest";
import { errorSummary, Frames } from "./frames.ts";

it("summarizes the missing picture without echoing the compiler transcript", () => {
	expect(
		errorSummary(
			"Unable to load picture or PDF file 'images/thesis/img_038.png'",
		),
	).toBe("找不到图片 images/thesis/img_038.png");
	expect(errorSummary("note: XeTeX\n! Undefined control sequence.\nl.3")).toBe(
		"Undefined control sequence.",
	);
});
const timings = { queueMs: 0, engineMs: 0, totalMs: 0 };
const page = (index: number, hash: string) => ({
	index,
	hash: hash.repeat(32),
	width: 600,
	height: 800,
});
const image = () => ({
	render: vi.fn(async () => Buffer.from("png")),
	release: vi.fn(),
});
const frame = (
	revision: number,
	hashes: string[],
	error = false,
): NativePacket => ({
	data: {
		kind: "frame",
		frame: {
			revision,
			pages: hashes.map((h, i) => page(i + 1, h)),
			diagnostics: error
				? [
						{
							path: "main.tex",
							line: 1,
							severity: "error",
							message: "EOF",
							raw: "EOF",
						},
					]
				: [],
		},
	},
	images: hashes.map(image),
});
const progressive = (
	revision: number,
	index: number,
	h: string,
): NativePacket => ({
	data: { kind: "page", revision, page: page(index, h) },
	images: [image()],
});
it("retains published and inherited pages across both error frames, then drops late results", () => {
	const frames = new Frames();
	frames.begin(1);
	frames.accept(frame(1, ["a", "b", "c"]), "converged", timings);
	frames.begin(2);
	frames.accept(progressive(2, 1, "d"), "live", timings);
	const expected = ["d", "b", "c"];
	for (const stage of ["live", "converged"] as const) {
		const result = frames.accept(frame(2, ["a"], true), stage, timings);
		expect(result?.pages.map((p) => p.hash[0])).toEqual(expected);
		expect(result?.diagnostics[0]?.message).toBe("EOF");
		expect(frames.accept(progressive(2, 2, "f"), "live", timings)).toBeNull();
	}
	frames.begin(3);
	expect(frames.accept(frame(2, ["a"]), "converged", timings)).toBeNull();
	expect(
		frames.accept(frame(3, ["d", "e"]), "converged", timings)?.pages,
	).toHaveLength(2);
	frames.close();
});
it("keeps retired images alive while an HTTP render is awaiting them", async () => {
	const frames = new Frames(),
		read = Promise.withResolvers<Buffer<ArrayBuffer>>(),
		first = image();
	first.render.mockReturnValue(read.promise);
	frames.begin(1);
	frames.accept({ ...frame(1, ["a"]), images: [first] }, "live", timings);
	const png = frames.render("a".repeat(32), 1);
	frames.begin(2);
	frames.accept(frame(2, ["b"]), "live", timings);
	expect(first.release).not.toHaveBeenCalled();
	read.resolve(Buffer.from("png"));
	await png;
	expect(first.release).toHaveBeenCalledTimes(1);
	frames.close();
});
it("serves the inherited native resolution while a higher-density session starts", async () => {
	const frames = new Frames(),
		initial = image(),
		replacement = image();
	frames.begin(1);
	frames.accept(
		{ ...frame(1, ["a"]), images: [initial] },
		"converged",
		timings,
	);
	frames.begin(2);
	await frames.render("a".repeat(32), 2);
	expect(initial.render).toHaveBeenCalledWith(1);
	frames.accept(
		{ ...frame(2, ["b"]), images: [replacement] },
		"live",
		timings,
		false,
		2,
	);
	await frames.render("b".repeat(32), 2);
	expect(replacement.render).toHaveBeenCalledWith(2);
	frames.close();
});

it("starts one visible PNG on resuming from convergence and shares it with the HTTP reader", async () => {
	const frames = new Frames(),
		asset = image();
	frames.begin(1);
	frames.accept(frame(1, ["a"]), "converged", timings);
	frames.begin(2);
	frames.accept(
		{ ...progressive(2, 1, "b"), images: [asset] },
		"live",
		timings,
		false,
		2,
		1,
	);
	expect(asset.render).toHaveBeenCalledTimes(1);
	expect(await frames.render("b".repeat(32), 2)).toEqual(Buffer.from("png"));
	expect(asset.render).toHaveBeenCalledTimes(1);
	frames.begin(3);
	frames.accept(progressive(3, 1, "c"), "live", timings);
	expect(() => frames.render("b".repeat(32), 2)).toThrow("页面已失效");
	frames.close();
});
