import { Sheet } from "./pdf/Sheet.tsx";

import "./pdf/view.css";
import {
	type CSSProperties,
	Fragment,
	type RefObject,
	useLayoutEffect,
	useRef,
	useState,
	useSyncExternalStore,
} from "react";
import { useStore } from "zustand";
import { gestures } from "./gestures.ts";
import { Download } from "./pdf/Download.tsx";
import { toggleSeam, useNavigation } from "./pdf/navigation.ts";
import { PdfSelection } from "./pdf/Selection.tsx";
import { label } from "./shell/keys.ts";
import { useStudio } from "./shell/workspace.ts";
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
	for (const offset of [0, -24, 24]) {
		const sheet = document
			.elementsFromPoint(x, y + offset)
			.find((el) => el.matches("[data-sheet]") && panel.contains(el));

		if (sheet) return Number(sheet.getAttribute("data-sheet"));
	}
	return undefined;
}
function Scale() {
	const { state, run } = useStudio();
	const zoom = useStore(state, (s) => s.zoom);
	return (
		<span className="zoom">
			<button
				type="button"
				aria-label="缩小 PDF"
				onClick={() => run("zoomOut")}
			>
				−
			</button>
			<button
				type="button"
				title="适应宽度"
				aria-label="适宽"
				onClick={() => run("resetZoom")}
			>
				{zoom}%
			</button>
			<button type="button" aria-label="放大 PDF" onClick={() => run("zoomIn")}>
				+
			</button>
		</span>
	);
}
export function PdfTools() {
	const { ws: workspace, state } = useStudio();
	const box = useStore(workspace.locations.state, (s) => s.box);
	const paired = useStore(workspace.store, (s) => s.paired);
	const translated = useStore(workspace.store, (s) => s.translated);
	const count = useStore(workspace.store, (s) =>
		s.frame?.missingResource ? 0 : s.frame?.pages.length,
	);
	const page = useStore(state, (s) => s.page);
	const trial = useStore(state, (s) => s.trial);

	return (
		<div className="pdf-tools">
			{paired && (
				<div className="side-tabs">
					{["原稿", "译稿"].map((name, i) => (
						<button
							type="button"
							key={name}
							aria-pressed={translated === !!i}
							onClick={() => workspace.switchPdf(!!i)}
						>
							{name}
						</button>
					))}
				</div>
			)}
			{trial ? <small className="trial-info">试读 · 仍为原稿</small> : null}
			<small>{count ? `${Math.min(page, count)} / ${count}` : ""}</small>
			<Scale />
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
			<Download />
		</div>
	);
}
function usePageLayers(panel: RefObject<HTMLDivElement | null>, count: number) {
	useLayoutEffect(() => {
		if (count && panel.current) return observePages(panel.current);
	}, [count, panel]);
}

function useScale(panel: RefObject<HTMLDivElement | null>) {
	const { state, ws } = useStudio();
	const density = useSyncExternalStore(observeDensity, pixelScale);
	const width = useStore(ws.store, (s) => s.frame?.pages[0]?.width);
	const [scale, set] = useState(density);
	useLayoutEffect(() => {
		const sheet = panel.current?.querySelector(".sheet");
		if (!sheet || !width) return;
		let timer: ReturnType<typeof setTimeout>;
		const update = () => {
			const pixels = sheet.getBoundingClientRect().width;
			if (!pixels) return;
			const ratio = pixels / width;
			const { fit, zoom } = state.getState();
			const percent = Math.round((100 * ratio * 72) / 96);
			if (fit && zoom !== percent) state.setState({ zoom: percent });
			clearTimeout(timer);
			timer = setTimeout(() => {
				const needed = ratio * devicePixelRatio;
				const target = needed >= 2.5 ? 3 : needed >= 1.5 ? 2 : 1;
				set(fit && density > target ? density : target);
			}, 160);
		};
		const observer = new ResizeObserver(update);
		observer.observe(sheet);
		update();
		return () => {
			observer.disconnect();
			clearTimeout(timer);
		};
	}, [state, width, panel, density]);
	return scale;
}
function usePages(workspace: WorkspaceView, count: number) {
	const panel = useRef<HTMLDivElement>(null);
	usePageLayers(panel, count);
	const scale = useScale(panel);
	const translated = useStore(workspace.store, (s) => s.translated);
	useLayoutEffect(() => {
		if (workspace.rpc.translated !== translated) return;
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
	}, [workspace, scale, translated]);
	return { panel, scale };
}
function Sheets({
	workspace,
	scale,
}: {
	workspace: WorkspaceView;
	scale: number;
}) {
	const studio = useStudio();
	const frame = useStore(workspace.store, (s) => s.frame);
	const seam = useStore(studio.state, (s) => s.seam);
	if (frame?.missingResource) return null;
	return frame?.pages.map((page, i) => (
		<Fragment key={page.index}>
			<Sheet workspace={workspace} {...page} scale={scale} />
			{i + 1 < frame.pages.length && (
				<button
					type="button"
					data-seam={page.index}
					className="seam"
					style={{ "--paper-width": `${page.width}pt` } as CSSProperties}
					aria-label={`固定页缝 ${page.index}`}
					aria-pressed={seam === page.index}
					onClick={() => toggleSeam(studio, page.index)}
				>
					{seam === page.index && "已固定 · Esc"}
				</button>
			)}
		</Fragment>
	));
}
function CompileStatus() {
	const { ws } = useStudio();
	const frame = useStore(ws.store, (s) => s.frame);
	const editing = useStore(ws.store, (s) => s.editing);
	if (editing || frame?.stage !== "converged")
		return (
			<div className="compile-line" role="progressbar" aria-label="编译 PDF" />
		);
	if (frame.missingResource) return null;
	const error = frame.diagnostics.find((d) => d.severity === "error");
	if (!error) return null;
	return (
		<div className="compile-error" key={frame.revision}>
			<button
				type="button"
				title="跳转到源码"
				onClick={() => ws.open(error.path, error.line)}
			>
				第 {error.line} 行：{error.message}
			</button>
			<details>
				<summary>完整日志</summary>
				<pre>{error.raw}</pre>
			</details>
		</div>
	);
}
function Resume() {
	const { prefs, state, run } = useStudio();
	const keys = useStore(prefs.state, (s) => s.keys);
	const paused = useStore(state, (s) => s.paused);
	return (
		paused && (
			<button className="resume" type="button" onClick={() => run("forward")}>
				跟回本段 <kbd>{label("forward", keys)}</kbd>
			</button>
		)
	);
}
export function Preview({ workspace }: { workspace: WorkspaceView }) {
	const count = useStore(workspace.store, (s) =>
		s.frame?.missingResource ? 0 : (s.frame?.pages.length ?? 0),
	);
	const { state, prefs } = useStudio();
	const invert = useStore(prefs.state, (s) => s.invert);
	const box = useStore(workspace.locations.state, (s) => s.box);
	const { panel, scale } = usePages(workspace, count);
	const translated = useStore(workspace.store, (s) => s.translated);
	const restored = useRef<boolean | undefined>(undefined);
	const position = useStore(workspace.store, (s) => s.frame?.position);
	useLayoutEffect(() => {
		if (!count || !panel.current || restored.current === translated) return;
		const box = panel.current;

		if (!position) {
			restored.current = translated;
			box.scrollTop = 0;
			return;
		}
		const sheet = box.querySelector<HTMLElement>(
			`[data-sheet="${position.page}"]`,
		);
		if (!sheet) {
			restored.current = undefined;
			return;
		}
		const align = () => {
			const bounds = sheet.getBoundingClientRect();
			if (!box.clientHeight || !bounds.height) return;
			box.scrollTop +=
				bounds.top -
				box.getBoundingClientRect().top +
				position.offset * bounds.height;
			restored.current = translated;
			observer.disconnect();
		};
		const observer = new ResizeObserver(align);
		observer.observe(sheet);
		observer.observe(box);
		return () => observer.disconnect();
	}, [count, translated, panel, position]);
	const timer = useRef<number>(undefined);
	const { seam, enabled } = useNavigation(panel);
	const zoom = useStore(state, (s) => s.zoom);
	const fit = useStore(state, (s) => s.fit);
	return (
		<section className={invert ? "pdf invert" : "pdf"} aria-label="PDF 预览">
			<CompileStatus />
			<PdfSelection />
			{enabled && !seam && <Resume />}
			<section
				tabIndex={-1}
				aria-label="PDF 页面"
				className={box ? "pages selecting" : "pages"}
				ref={panel}
				data-fit={fit ? "" : undefined}
				style={{ "--zoom": zoom / 100 } as CSSProperties}
				onScroll={(e) => {
					const page = currentPage(e.currentTarget);
					if (page && page !== state.getState().page) state.setState({ page });
					const box = e.currentTarget;
					clearTimeout(timer.current);
					timer.current = window.setTimeout(() => {
						if (workspace.rpc.translated !== translated) return;
						const sheet = box.querySelector<HTMLElement>(
							`[data-sheet="${page}"]`,
						);
						if (!sheet || !page) return;
						const b = sheet.getBoundingClientRect();
						if (b.height)
							void workspace.rpc
								.call("preview.position", {
									page,
									offset: (box.getBoundingClientRect().top - b.top) / b.height,
								})
								.catch(workspace.fault);
					}, 100);
				}}
			>
				<Sheets workspace={workspace} scale={scale} />
			</section>
		</section>
	);
}
