export const shortcuts = {
	agent: ["问 Agent", "Mod+K"],
	palette: ["命令面板", "Mod+P"],
	sidebar: ["切换侧栏", "Mod+B"],
	save: ["保存当前文档", "Mod+S"],
	settings: ["打开设置", "Mod+,"],
	forward: ["跳 PDF / 跟回本段", "Alt+Enter"],
	error: ["下一条编译错误", "F8"],
	accept: ["试读 · 接受", "Mod+Enter"],
	reject: ["试读 · 拒绝", "Alt+Shift+Backspace"],
	original: ["试读 · 按住看原文", "Space"],
	seam: ["固定页缝", "P"],
	zoomIn: ["放大 PDF", "Mod+="],
	zoomOut: ["缩小 PDF", "Mod+-"],
	resetZoom: ["PDF 适宽", "Mod+0"],
	close: ["退出当前浮层", "Escape"],
} as const;
export type Command = keyof typeof shortcuts;
export const commands = Object.keys(shortcuts) as Command[];
export const mac = /Mac/.test(navigator.platform);
export function combination(e: KeyboardEvent) {
	if (
		e.isComposing ||
		[
			"Control",
			"Meta",
			"Alt",
			"Shift",
			"Dead",
			"Process",
			"Unidentified",
		].includes(e.key)
	)
		return "";
	const key =
		e.key === "+" && e.code === "Equal"
			? "="
			: e.code.startsWith("Key")
				? e.code.slice(3)
				: e.key === " "
					? "Space"
					: e.key;
	return [
		e.metaKey && (mac || e.code === "KeyS" ? "Mod" : "Meta"),
		e.ctrlKey && (mac ? "Ctrl" : "Mod"),
		e.altKey && "Alt",
		e.shiftKey && e.key !== "+" && "Shift",
		key,
	]
		.filter(Boolean)
		.join("+");
}
export function binding(id: Command, keys: Record<string, string>) {
	return keys[id] ?? shortcuts[id][1];
}
export function label(id: Command, keys: Record<string, string>) {
	const key = binding(id, keys).replace("+=", "++").replace("Space", "空格");
	return mac
		? key
				.replace("Mod+", "⌘")
				.replace("Alt+", "⌥")
				.replace("Shift+", "⇧")
				.replace("Enter", "↵")
				.replace("Escape", "Esc")
		: key.replace("Mod+", "Ctrl+");
}
