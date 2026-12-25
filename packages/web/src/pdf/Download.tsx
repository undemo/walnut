import { useId, useRef, useState } from "react";
import { useStore } from "zustand";
import { useStudio } from "../shell/workspace.ts";

export function Download() {
	const { ws } = useStudio();
	const menu = useRef<HTMLDivElement>(null);
	const id = useId();
	const [busy, setBusy] = useState(false);
	const frame = useStore(ws.store, (s) => s.frame);
	const editing = useStore(ws.store, (s) => s.editing);
	const failed = frame?.diagnostics.some((d) => d.severity === "error");
	const ready =
		!editing &&
		!failed &&
		frame?.stage === "converged" &&
		frame.pages.length > 0;
	async function download(format: "pdf" | "docx") {
		menu.current?.hidePopover();
		if (format === "pdf" && !ready) return;
		setBusy(true);
		try {
			const name = ws.rpc.translated ? "translation" : "main";
			const file =
				format === "pdf" && frame
					? await ws.rpc.pdf(frame.revision)
					: await ws.rpc.docx();
			const link = document.createElement("a");
			link.href = URL.createObjectURL(file);
			link.download = `${name}.${format}`;
			link.click();
			setTimeout(() => URL.revokeObjectURL(link.href), 1000);
		} catch (error) {
			ws.locations.state.setState({
				message: error instanceof Error ? error.message : "下载失败",
			});
		} finally {
			setBusy(false);
		}
	}
	return (
		<>
			<button
				type="button"
				className="download-pdf"
				title={busy ? "正在导出…" : "下载"}
				aria-label="下载"
				aria-busy={busy}
				disabled={busy}
				popoverTarget={id}
				onClick={(e) => {
					const box = e.currentTarget.getBoundingClientRect();
					if (menu.current) {
						menu.current.style.top = `${box.bottom + 5}px`;
						menu.current.style.right = `${Math.max(6, window.innerWidth - box.right)}px`;
					}
				}}
			>
				<svg
					width="16"
					height="16"
					viewBox="0 0 20 20"
					fill="none"
					stroke="currentColor"
					strokeWidth="1.6"
					strokeLinecap="round"
					strokeLinejoin="round"
					aria-hidden="true"
				>
					<path d="M10 2v10m-4-4 4 4 4-4M3 13v3a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-3" />
				</svg>
			</button>
			<div id={id} ref={menu} className="download-menu" popover="auto">
				<button
					type="button"
					disabled={!ready}
					title={
						ready
							? undefined
							: failed
								? "请修复编译错误后再下载"
								: "编译完成后可下载 PDF"
					}
					onClick={() => download("pdf")}
				>
					下载 PDF
				</button>
				<button type="button" onClick={() => download("docx")}>
					导出 Word
				</button>
			</div>
		</>
	);
}
