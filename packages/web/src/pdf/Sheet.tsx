import type { PreviewFrame } from "@leaf/protocol";
import {
	type CSSProperties,
	memo,
	type RefObject,
	useLayoutEffect,
	useRef,
	useState,
} from "react";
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
	const { index, hash, width, height } = page;
	const shown = box.querySelector("img");
	if (shown?.dataset.hash === hash && shown.dataset.scale === String(scale))
		return;
	const image = pageImage(page);
	const ratio = `${width} / ${height}`;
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
		// 还没显示就滚走了：取消下载，服务器跳过排队中的编码。
		if (!image.isConnected) image.removeAttribute("src");
	};
}
/** 只加载视口上下各约两屏内的页面，远处的页滚到附近再取。 */
function useNear(host: RefObject<HTMLDivElement | null>) {
	const [near, set] = useState(false);
	useLayoutEffect(() => {
		const box = host.current;
		if (!box) return;
		const observer = new IntersectionObserver(
			([entry]) => set(entry?.isIntersecting ?? false),
			{ root: box.closest(".pages"), rootMargin: "200% 0px" },
		);
		observer.observe(box);
		return () => observer.disconnect();
	}, [host]);
	return near;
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
	const near = useNear(host);
	useLayoutEffect(() => {
		const box = host.current;
		if (box && !box.firstChild) box.style.aspectRatio = `${width} / ${height}`;
	}, [width, height]);
	useLayoutEffect(() => {
		const box = host.current;
		if (box && near)
			return loadSheet(box, {
				workspace,
				hash,
				index,
				width,
				height,
				scale,
			});
	}, [workspace, hash, index, width, height, scale, near]);
	return (
		<div
			className="sheet"
			ref={host}
			data-sheet={index}
			style={{ "--paper-width": `${width}pt` } as CSSProperties}
		/>
	);
});
