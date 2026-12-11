import type { PreviewFrame } from "@leaf/protocol";
import { useLayoutEffect, useRef, useSyncExternalStore } from "react";
import { useStore } from "zustand";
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
interface SheetProps {
	workspace: WorkspaceView;
	page: PreviewFrame["pages"][number];
	scale: number;
}
function pageImage({ index, width, height, hash }: SheetProps["page"]) {
	const image = new Image();
	image.alt = `第 ${index} 页`;
	image.width = Math.round(width);
	image.height = Math.round(height);
	image.dataset.page = String(index);
	image.dataset.hash = hash;
	image.setAttribute("elementtiming", `leaf-page-${index}`);
	return image;
}
function Sheet({ workspace, page, scale }: SheetProps) {
	const host = useRef<HTMLDivElement>(null);
	const { hash, index, width, height } = page;
	useLayoutEffect(() => {
		const box = host.current;
		if (!box) return;
		const ratio = `${width} / ${height}`;
		if (!box.firstChild) box.style.aspectRatio = ratio;
		let current = true;
		const image = pageImage({ index, width, height, hash });
		image.src = workspace.rpc.pageUrl(hash, scale);
		workspace.requested(index, hash, scale);
		void image
			.decode()
			.then(() => {
				if (
					current &&
					pixelScale() === scale &&
					(!box.firstChild || image.naturalWidth + 1 >= width * scale) &&
					workspace.matches(index, hash)
				) {
					box.style.aspectRatio = ratio;
					box.replaceChildren(image);
				}
			})
			.catch(() => {
				if (current && workspace.matches(index, hash))
					workspace.note(`第 ${index} 页图像加载失败`);
			});
		return () => {
			current = false;
		};
	}, [workspace, hash, index, width, height, scale]);
	return <div className="sheet" ref={host} data-sheet={index} />;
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
export function Preview({ workspace }: { workspace: WorkspaceView }) {
	const frame = useStore(workspace.store, (s) => s.frame);
	const scale = useSyncExternalStore(observeDensity, pixelScale);
	const panel = useRef<HTMLDivElement>(null);
	useLayoutEffect(() => {
		void workspace.rpc
			.call("preview.setScale", { scale })
			.catch(workspace.fault);
		workspace.visiblePage = () =>
			panel.current ? currentPage(panel.current) : undefined;
		return () => {
			workspace.visiblePage = () => undefined;
		};
	}, [workspace, scale]);
	return (
		<section>
			<h2>
				PDF 预览 <small>{frame && `${frame.pages.length} 页`}</small>
			</h2>
			<div className="pages" ref={panel}>
				{frame?.pages.map((page) => (
					<Sheet
						key={page.index}
						workspace={workspace}
						page={page}
						scale={scale}
					/>
				))}
				{!frame && <p>正在编译…</p>}
			</div>
		</section>
	);
}
