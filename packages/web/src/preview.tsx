import type { PreviewFrame } from "@leaf/protocol";
import {
	memo,
	type RefObject,
	useLayoutEffect,
	useRef,
	useSyncExternalStore,
} from "react";
import { useStore } from "zustand";
import { gestures } from "./gestures.ts";
import type { WorkspaceView } from "./store.ts";

function pixelScale(): 1 | 2 | 3 {
	return devicePixelRatio >= 2.5 ? 3 : devicePixelRatio >= 1.5 ? 2 : 1;
}
function observeDensity(onChange: () => void) {
	let query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
	function changed() {
		query.removeEventListener("change", changed);
		query = matchMedia(`(resolution: ${devicePixelRatio}dppx)`);
		query.addEventListener("change", changed);
		onChange();
	}
	query.addEventListener("change", changed);
	return () => query.removeEventListener("change", changed);
}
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
	image.onload = () => {
		if (
			!valid() ||
			pixelScale() !== scale ||
			(box.firstChild && image.naturalWidth + 1 < width * scale)
		)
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
const Sheet = memo(function Sheet({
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
	return <div className="sheet" ref={host} data-sheet={index} />;
});
function observePages(panel: HTMLElement) {
	const observer = new IntersectionObserver(
		(entries) => {
			for (const entry of entries)
				entry.target.classList.toggle("visible", entry.isIntersecting);
		},
		{ root: panel },
	);
	for (const sheet of panel.querySelectorAll(".sheet")) observer.observe(sheet);
	return () => observer.disconnect();
}

function currentPage(panel: HTMLElement) {
	const rect = panel.getBoundingClientRect();
	const x = rect.left + rect.width / 2,
		y = rect.top + rect.height / 2;
	for (const offset of [0, -8, 8]) {
		const sheet = document
			.elementFromPoint(x, y + offset)
			?.closest<HTMLElement>("[data-sheet]");
		if (sheet && panel.contains(sheet)) return Number(sheet.dataset.sheet);
	}
	return undefined;
}
function PreviewTitle({
	workspace,
	box,
	count,
}: {
	workspace: WorkspaceView;
	box: boolean;
	count: number | undefined;
}) {
	return (
		<div className="pane-title">
			<h2>
				PDF 预览 <small>{count !== undefined && `${count} 页`}</small>
			</h2>
			<button
				type="button"
				aria-pressed={box}
				onClick={() => {
					workspace.locations.cancel();
					workspace.locations.state.setState({ box: !box });
				}}
			>
				框选
			</button>
		</div>
	);
}
function usePageLayers(panel: RefObject<HTMLDivElement | null>, count: number) {
	useLayoutEffect(() => {
		if (count && panel.current) return observePages(panel.current);
	}, [count, panel]);
}

export function Preview({ workspace }: { workspace: WorkspaceView }) {
	const frame = useStore(workspace.store, (s) => s.frame);
	const box = useStore(workspace.locations.state, (s) => s.box);
	const scale = useSyncExternalStore(observeDensity, pixelScale);
	const panel = useRef<HTMLDivElement>(null);
	usePageLayers(panel, frame?.pages.length ?? 0);
	useLayoutEffect(() => {
		const node = panel.current;
		const detach = node && gestures(node, workspace);
		void workspace.rpc
			.call("preview.setScale", { scale })
			.catch(workspace.fault);
		workspace.visiblePage = () => (node ? currentPage(node) : undefined);
		return () => {
			detach?.();
			workspace.visiblePage = () => undefined;
		};
	}, [workspace, scale]);
	return (
		<section>
			<PreviewTitle
				workspace={workspace}
				box={box}
				count={frame?.pages.length}
			/>
			<div className={box ? "pages selecting" : "pages"} ref={panel}>
				{frame?.pages.map((page) => (
					<Sheet
						key={page.index}
						workspace={workspace}
						{...page}
						scale={scale}
					/>
				))}
				{!frame && <p>正在编译…</p>}
			</div>
		</section>
	);
}
