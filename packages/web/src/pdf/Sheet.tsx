import type { PreviewFrame } from "@leaf/protocol";
import { type CSSProperties, memo, useLayoutEffect, useRef } from "react";
import type { WorkspaceView } from "../store.ts";

type Page = PreviewFrame["pages"][number];
type SheetProps = Page & { workspace: WorkspaceView; scale: number };
function pageImage({ index, width, height }: Page) {
	const image = new Image();
	image.draggable = false;
	image.alt = `第 ${index} 页`;
	image.width = Math.round(width);
	image.height = Math.round(height);
	image.dataset.page = String(index);
	image.setAttribute("elementtiming", `leaf-page-${index}`);
	return image;
}
async function displayImage(
	box: HTMLElement,
	image: HTMLImageElement,
	ratio: string,
	hash: string,
	valid: () => boolean,
) {
	const old = box.querySelector("img");
	const decodeFirst = !old || !box.classList.contains("visible");
	if (decodeFirst) await image.decode();
	if (!valid()) return;
	if (!decodeFirst && old?.dataset.hash)
		box.style.backgroundImage = `url("${old.src}")`;
	box.style.aspectRatio = ratio;
	box.replaceChildren(image);
	try {
		if (!decodeFirst) await image.decode();
		if (box.firstChild !== image) return;
		image.dataset.hash = hash;
		box.style.backgroundImage = "";
	} catch (error) {
		if (box.firstChild === image && old) box.replaceChildren(old);
		throw error;
	}
}
function loadSheet(
	box: HTMLDivElement,
	{ workspace, scale, ...page }: SheetProps,
) {
	const { index, hash, width, height } = page,
		image = pageImage(page);
	const ratio = `${width} / ${height}`;
	if (!box.firstChild) box.style.aspectRatio = ratio;
	let current = true;
	const valid = () => current && workspace.matches(index, hash) === true;
	const error = () => {
		if (valid()) workspace.note(`第 ${index} 页图像加载失败`);
	};
	image.dataset.scale = String(scale);
	image.onload = () => {
		if (!valid() || (box.firstChild && image.naturalWidth + 1 < width * scale))
			return;
		void displayImage(box, image, ratio, hash, valid)
			.then(() => {
				if (valid()) workspace.locations.progress();
			})
			.catch(error);
	};
	image.onerror = error;
	image.src = workspace.rpc.pageUrl(hash, scale);
	workspace.requested(index, hash, scale);
	return () => {
		current = false;
	};
}
export const Sheet = memo(function Sheet({
	workspace,
	hash,
	index,
	width,
	height,
	scale,
}: SheetProps) {
	const host = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		const box = host.current;
		if (box)
			return loadSheet(box, {
				workspace,
				hash,
				index,
				width,
				height,
				scale,
			});
	}, [workspace, hash, index, width, height, scale]);
	return (
		<div
			className="sheet"
			ref={host}
			data-sheet={index}
			style={{ "--paper-width": `${width}pt` } as CSSProperties}
		/>
	);
});
