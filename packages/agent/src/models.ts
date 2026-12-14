import {
	type Api,
	createModels,
	type Model,
	type Models,
} from "@earendil-works/pi-ai";
import { LeafError, type Session } from "@leaf/protocol";

const presets: Pick<Model<Api>, "provider" | "id" | "name" | "compat">[] = [
	{
		provider: "openrouter",
		id: "deepseek/deepseek-v4.1-flash-1017",
		name: "DeepSeek V4.1 Flash · Pearl Research",
		compat: {
			openRouterRouting: { only: ["pearl-research"], allow_fallbacks: false },
		},
	},
];

/** Register only preset models, keeping pi's built-in auth and streaming implementations. */
export async function environmentModels() {
	const { builtinProviders } = await import(
		"@earendil-works/pi-ai/providers/all"
	);
	const models = createModels({
		authContext: {
			env: async (name) =>
				/(_API_KEY|_TOKEN)$/.test(name) ? process.env[name] : undefined,
			fileExists: async () => false,
		},
	});
	for (const provider of builtinProviders()) {
		const selected = presets
			.filter((p) => p.provider === provider.id)
			.flatMap(({ id, name, compat }) => {
				const base = provider.getModels().find((m) => m.id === id);
				return base
					? [{ ...base, name, compat: { ...base.compat, ...compat } }]
					: [];
			});
		if (!selected.length) continue;
		const getModels = () => selected;
		models.setProvider({ ...provider, getModels, getAllModels: getModels });
	}
	return models;
}

/** Single translation request, with the same credential and routing catalog as the agent. */
export async function completeTranslation(
	models: Models,
	system: string,
	user: string,
	signal: AbortSignal,
) {
	const [model] = await models.getAvailable();
	if (!model) throw new LeafError("model_unavailable", "未配置翻译模型凭据");
	const result = await models.completeSimple(
		model,
		{
			systemPrompt: system,
			messages: [{ role: "user", content: user, timestamp: Date.now() }],
		},
		{ signal, cacheRetention: "short" },
	);
	if (result.stopReason !== "stop")
		throw new Error(result.errorMessage || result.stopReason);
	const text = result.content
		.map((c) => (c.type === "text" ? c.text : ""))
		.join("");
	const { input, output, cacheRead, cacheWrite } = result.usage;
	return { text, usage: { input, output, cacheRead, cacheWrite } };
}

export async function listModels(models: Models) {
	return (await models.getAvailable()).map(({ provider, id, name }) => ({
		provider,
		id,
		name,
	}));
}

export async function availableModel(
	models: Models,
	{ provider, id }: Session["model"],
) {
	const model = (await models.getAvailable(provider)).find((m) => m.id === id);
	if (!model)
		throw new LeafError(
			"model_unavailable",
			"该模型不在可用预设中，请检查密钥或新建会话",
		);
	return model;
}
