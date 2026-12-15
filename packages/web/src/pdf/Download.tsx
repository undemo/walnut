import { useState } from "react";
import { useStore } from "zustand";
import { useStudio } from "../shell/workspace.ts";

/** Only the successful final frame corresponds to a downloadable PDF. */
export function Download() {
	const { ws } = useStudio();
	const [busy, setBusy] = useState(false);
	const frame = useStore(ws.store, (s) => s.frame);
	const editing = useStore(ws.store, (s) => s.editing);
	const failed = frame?.diagnostics.some((d) => d.severity === "error");
	const ready =
		!editing &&
		!failed &&
		frame?.stage === "converged" &&
		frame.pages.length > 0;
	const title = ready
		? "下载 PDF"
		: failed
			? "请修复编译错误后再下载"
			: "编译完成后可下载 PDF";
	async function download() {
		if (!frame) return;
		setBusy(true);
		try {
			const translated = ws.rpc.translated;
			const pdf = await ws.rpc.pdf(frame.revision);
			const link = document.createElement("a");
			link.href = URL.createObjectURL(pdf);
			link.download = translated ? "translation.pdf" : "main.pdf";
			link.click();
			setTimeout(() => URL.revokeObjectURL(link.href), 1000);
		} catch (error) {
			ws.locations.state.setState({
				message: error instanceof Error ? error.message : "PDF 下载失败",
			});
		} finally {
			setBusy(false);
		}
	}
	return (
		<button
			type="button"
			className="download-pdf"
			title={title}
			aria-label="下载 PDF"
			disabled={!ready || busy}
			onClick={download}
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
	);
}
