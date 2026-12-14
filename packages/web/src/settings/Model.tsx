import type { Result } from "@leaf/protocol";
import { useStore } from "zustand";
import type { Preferences } from "./preferences.ts";

type Model = Result<"agent.listModels">["models"][number];
const key = (model: Model) => `${model.provider}/${model.id}`;
export function useModel(prefs: Preferences, models: Model[]) {
	const selected = useStore(prefs.state, (s) => s.model);
	return Math.max(
		0,
		models.findIndex((m) => key(m) === selected),
	);
}

export function ModelSelect({
	prefs,
	models,
	name,
}: {
	prefs: Preferences;
	models: Model[];
	name: string;
}) {
	const choice = useModel(prefs, models);
	return (
		<select
			aria-label={name}
			value={choice}
			disabled={!models.length}
			onChange={(e) => {
				const item = models[e.target.selectedIndex];
				if (item) prefs.state.setState({ model: key(item) });
			}}
		>
			{!models.length && <option>无可用模型</option>}
			{models.map((model, i) => (
				<option key={key(model)} value={i}>
					{model.name}
				</option>
			))}
		</select>
	);
}
