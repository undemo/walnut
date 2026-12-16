import type { ModelThinkingLevel } from "@leaf/protocol";
import { createStore } from "zustand/vanilla";
import type { Preset } from "../shell/layout.ts";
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
export const fonts = {
	mono: "系统等宽",
	jet: "JetBrains Mono（若已安装）",
	sans: "系统无衬线",
	serif: "宋体 / 衬线",
};
export const widths = { compact: 360, standard: 440, wide: 560 };
const modelDefaults: { model: string; thinking: ModelThinkingLevel } = {
	model: "",
	thinking: "off",
};
const defaults = {
	labels: undefined as Partial<Record<string, string>> | undefined,
	list: false,
	code: "auto",
	font: "jet" as keyof typeof fonts,
	line: 1.75,
	gutter: 26,
	numbers: true,
	flash: "#ffcf41",
	retries: 3,
	math: true,
	size: "standard" as keyof typeof widths,
	radius: 14,
	blur: 8,
	density: "normal",
	messages: "bubble",
	...modelDefaults,
	instructions: "",
	layout: "classic" as Exclude<Preset, "reset">,
	floatBox: null as FloatBox | null,
	palette: "sky",
	mode: "light",
	accent: "",
	ui: 14,
	editor: 14.5,
	opacity: 68,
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
	root.dataset.code = p.code;
	root.dataset.numbers = String(p.numbers);
	root.dataset.font = p.font;
	root.dataset.density = p.density;
	root.dataset.messages = p.messages;
	root.dataset.mode = p.mode === "auto" ? (dark ? "dark" : "light") : p.mode;
	if (window.walnut) {
		root.dataset.desktop = window.walnut.platform;
		window.walnut.titleColor(
			getComputedStyle(root).getPropertyValue("--ink-1").trim(),
		);
	}
	const css = root.style;
	css.setProperty("--ui-fs", `${p.ui}px`);
	css.setProperty("--float-blur", `${p.blur}px`);
	css.setProperty("--float-radius", `${p.radius}px`);
	css.setProperty("--number-width", `${p.gutter}px`);
	css.setProperty("--pdf-highlight", p.flash);
	css.setProperty("--editor-line", String(p.line));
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
export type Preferences = ReturnType<typeof preferences>;
export function preferences() {
	const state = createStore(read);
	const media = matchMedia("(prefers-color-scheme: dark)");
	function mount() {
		const paint = () => render(state.getState(), media.matches);
		paint();
		media.addEventListener("change", paint);
		const sync = (e: StorageEvent) => {
			if (e.key === key) state.setState(read());
		};
		window.addEventListener("storage", sync);
		const off = state.subscribe((p) => {
			paint();
			localStorage.setItem(key, JSON.stringify(p));
		});
		return () => {
			off();
			media.removeEventListener("change", paint);
			window.removeEventListener("storage", sync);
		};
	}
	return { state, mount };
}
