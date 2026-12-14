import type { Diagnostic } from "@leaf/protocol";
import { useStudio } from "./workspace.ts";

export function CopyDetail({
	children,
	diagnostic,
}: {
	children: string;
	diagnostic?: Diagnostic;
}) {
	const { state } = useStudio();
	async function copy() {
		let text = children;
		if (diagnostic) {
			const { path, line, raw, message } = diagnostic;
			const location = `${path}:${line}`;
			text = raw || message;
			if (!text.includes(`${location}:`)) text = `${location}\n${text}`;
		}
		try {
			await navigator.clipboard.writeText(text);
			state.setState({ notice: "已复制到剪贴板" });
		} catch {
			state.setState({ notice: "复制失败，请检查剪贴板权限" });
		}
	}
	return (
		<button
			type="button"
			title="复制完整原文"
			className="copy-detail"
			onClick={copy}
		>
			{children}
		</button>
	);
}
