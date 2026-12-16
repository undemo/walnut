import { expect, test } from "vitest";
import { removeImage, tags } from "./agent-images.ts";

test("insert consecutive labels and renumber image references after removal", () => {
	const images = ["a", "b", "c"].map((key) => ({
		key,
		data: key,
		thumbnail: key,
	}));
	const text = `对比${tags(0, 2)}，再看${tags(2, 1)}`;
	expect(removeImage(text, images, 1)).toEqual({
		draft: "对比图片 #1 ，再看图片 #2",
		images: [images[0], images[2]],
	});
});
