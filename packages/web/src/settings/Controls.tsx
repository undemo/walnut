import { createContext, type ReactNode, use } from "react";
import { useStore } from "zustand";
import type { Preferences } from "./preferences.ts";
export const Options = createContext<Preferences | null>(null);
export function usePrefs() {
	const prefs = use(Options);
	if (!prefs) throw Error("设置尚未打开");
	return prefs;
}

export function Slider({
	name,
	id,
	min = 12,
	max,
	step = 0.5,
	unit = "px",
	children,
}: {
	name: string;
	id: "ui" | "gutter" | "retries" | "editor" | "line" | "opacity" | "blur";
	min?: number;
	max: number;
	step?: number;
	unit?: string;
	children?: ReactNode;
}) {
	const { state } = usePrefs();
	const value = useStore(state, (p) => p[id]);
	return (
		<div className="setting slider">
			<span>{name}</span>
			<input
				aria-label={name}
				type="range"
				min={min}
				max={max}
				step={step}
				value={value}
				onChange={(e) => state.setState({ [id]: e.target.valueAsNumber })}
			/>
			<output>
				{value}
				{unit}
			</output>
			{children}
		</div>
	);
}
export function Toggle({
	id,
	name,
	note,
}: {
	id: "invert" | "numbers" | "math" | "follow";
	name: string;
	note: string;
}) {
	const { state } = usePrefs();
	const checked = useStore(state, (p) => p[id]);
	return (
		<label className="setting">
			<span>
				{name}
				<small>{note}</small>
			</span>
			<input
				type="checkbox"
				checked={checked}
				onChange={(e) => state.setState({ [id]: e.target.checked })}
			/>
		</label>
	);
}
export function Segments<T extends string>({
	name,
	items,
	value,
	choose,
}: {
	name: string;
	items: Record<T, string>;
	value: string;
	choose: (key: T) => void;
}) {
	return (
		<fieldset className="segments" aria-label={name}>
			{(Object.keys(items) as T[]).map((key) => (
				<button
					key={key}
					type="button"
					aria-pressed={value === key}
					onClick={() => choose(key)}
				>
					{items[key]}
				</button>
			))}
		</fieldset>
	);
}
