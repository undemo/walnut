import { chatImageLimit } from "@leaf/protocol";
export type DraftImage = { key: string; data: string; thumbnail: string };

export async function prepareImage(file: File): Promise<DraftImage> {
	const image = await createImageBitmap(file);
	function jpeg(limit: number, quality: number) {
		const scale = Math.min(1, limit / Math.max(image.width, image.height));
		const canvas = document.createElement("canvas");
		canvas.width = Math.max(1, Math.round(image.width * scale));
		canvas.height = Math.max(1, Math.round(image.height * scale));
		const ctx = canvas.getContext("2d");
		if (!ctx) throw Error("无法处理图片");
		ctx.fillStyle = "white";
		ctx.fillRect(0, 0, canvas.width, canvas.height);
		ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
		return canvas
			.toDataURL("image/jpeg", quality)
			.slice("data:image/jpeg;base64,".length);
	}
	try {
		const data = jpeg(2000, 0.89);
		return {
			key: crypto.randomUUID(),
			data: data.length > chatImageLimit.base64 ? jpeg(1800, 0.72) : data,
			thumbnail: jpeg(128, 0.8),
		};
	} finally {
		image.close();
	}
}

export function tags(start: number, count: number) {
	return Array.from({ length: count }, (_, i) => `图片 #${start + i + 1}`).join(
		" ",
	);
}
export function removeImage(
	draft: string,
	images: DraftImage[],
	index: number,
) {
	return {
		images: images.filter((_, i) => i !== index),
		draft: draft.replace(/图片 #(\d+)/g, (tag, n) => {
			const i = Number(n) - 1;
			if (i === index) return "";
			return i > index && i < images.length ? `图片 #${i}` : tag;
		}),
	};
}
