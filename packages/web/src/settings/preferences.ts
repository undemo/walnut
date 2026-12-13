import { createStore } from "zustand/vanilla";
export const palettes = {
	sky: "澄蓝浅绿",
	warm: "暖纸琥珀",
	slate: "青灰竹影",
	wisteria: "紫雾星尘",
	moss: "墨绿林语",
};
export const modes = { light: "白天", dark: "夜间", auto: "跟随系统" };
export type FloatBox = {
	left: number;
	top: number;
	width: number;
	height: number;
};
const defaults = {
	floatBox: null as FloatBox | null,
	palette: "sky",
	mode: "light",
	accent: "",
	ui: 14,
	editor: 14.5,
	opacity: 62,
	follow: true,
	invert: false,
	keys: {} as Record<string, string>,
};
const key = "walnut.preferences";
function read() {
	try {
		return {
			...defaults,
			...JSON.parse(localStorage.getItem(key) ?? "{}"),
		} as typeof defaults;
	} catch {
		return defaults;
	}
}
function render(p: typeof defaults, dark: boolean) {
	const root = document.documentElement;
	root.dataset.palette = p.palette;
	root.dataset.mode = p.mode === "auto" ? (dark ? "dark" : "light") : p.mode;
	const css = root.style;
	css.setProperty("--ui-fs", `${p.ui}px`);
	css.setProperty("--ed-fs", `${p.editor}px`);
	css.setProperty("--float-opacity", String(p.opacity / 100));
	const rgb = p.accent
		.slice(1)
		.match(/../g)
		?.map((v) => Number.parseInt(v, 16))
		.join(",");
	css.setProperty("--accent", p.accent);
	css.setProperty("--accent-rgb", rgb ?? "");
	css.setProperty(
		"--accent-soft",
		rgb ? "color-mix(in srgb,var(--accent) 14%,var(--bg-card))" : "",
	);
	css.setProperty(
		"--accent-hover",
		rgb ? "color-mix(in srgb,var(--accent) 82%,var(--ink-1))" : "",
	);
}
export function preferences() {
	const state = createStore(read);
	const media = matchMedia("(prefers-color-scheme: dark)");
	function mount() {
		const paint = () => render(state.getState(), media.matches);
		paint();
		media.addEventListener("change", paint);
		const off = state.subscribe((p) => {
			paint();
			localStorage.setItem(key, JSON.stringify(p));
		});
		return () => {
			off();
			media.removeEventListener("change", paint);
		};
	}
	return { state, mount };
}
