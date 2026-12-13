import type { PreviewFrame, Rect, Result, View } from "@leaf/protocol";
export interface DisplayPage {
	image: HTMLImageElement;
	page: number;
	hash: string;
	width: number;
	height: number;
	view: View;
}
export function mark(
	image: HTMLImageElement,
	rect: Rect,
	width: number,
	height: number,
	cls: string,
) {
	const el = document.createElement("div");
	el.className = cls;
	Object.assign(el.style, {
		left: `${(100 * rect.x) / width}%`,
		top: `${(100 * rect.y) / height}%`,
		width: `${(100 * rect.width) / width}%`,
		height: `${(100 * rect.height) / height}%`,
	});
	image.parentElement?.append(el);
	return el;
}
/** Wait for all the corresponding page images before starting one animation. */
export function flash(
	hits: Result<"sync.forward">["hits"],
	frame: PreviewFrame,
	align?: number,
) {
	const targets = [];
	for (const { page, hash, rect } of hits) {
		const image = document.querySelector<HTMLImageElement>(
			`img[data-page="${page}"]`,
		);
		const p = frame.pages.find((p) => p.index === page);
		if (!p || p.hash !== hash || image?.dataset.hash !== hash) return false;
		targets.push({ image, rect, width: p.width, height: p.height });
	}
	for (const old of document.querySelectorAll(".pdf-flash")) old.remove();
	const flashes = targets.map(({ image, rect, width, height }) => {
		const el = mark(image, rect, width, height, "pdf-flash");
		el.addEventListener("animationend", () => el.remove(), { once: true });
		return el;
	});
	const first = flashes[0];
	const box = first?.closest(".pages");
	if (first && box && align !== undefined) {
		const b = box.getBoundingClientRect();
		const target = Math.max(b.top + 12, Math.min(b.bottom - 32, align));
		first.classList.add("aligned");
		box.scrollBy({
			top: first.getBoundingClientRect().top - target,
			behavior: "smooth",
		});
	} else
		first?.scrollIntoView({
			block: "center",
			inline: "nearest",
			behavior: "instant",
		});
	return true;
}
