import { expect, it } from "vitest";
import { byteOffset, Cancellation, NativeBuild, utf16Offset } from "./index.ts";

it("converts UTF-16 offsets and preserves invalid offset codes", () => {
	expect(byteOffset("中🙂", 3)).toBe(7);
	expect(utf16Offset("中🙂", 3)).toBe(1);
	expect(() => byteOffset("中🙂", 2)).toThrowError(
		expect.objectContaining({ code: "InvalidArg" }),
	);
});

it("cancels a superseded build on the native worker", async () => {
	const token = new Cancellation();
	token.cancel();
	await expect(
		NativeBuild.run("fixtures/zh-thesis", 1, 72, false, token),
	).rejects.toMatchObject({
		code: "Cancelled",
	});
});
