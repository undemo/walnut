import {
	type Api,
	type CredentialStore,
	createModels,
	getSupportedThinkingLevels,
	type Model,
	type Models,
} from "@earendil-works/pi-ai";
import { LeafError, type Session } from "@leaf/protocol";

export const loginExpired = "账号登录已失效，请在 设置 → Agent 重新登录";

/** pi wraps both local failures and OAuth responses in the same ModelsError. */
export function authMessage(error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	const cause =
		error instanceof Error && error.cause instanceof Error
			? error.cause
			: error;
	if (/Invalid OpenAI Codex device (?:code|auth token) response/i.test(message))
		return "OpenAI 返回的设备登录信息不完整，请重新登录。";
	if (/OpenAI Codex.*(?:\(403\)|status 403\b)/i.test(message)) {
		if (
			/unsupported_country_region_territory|country,? region,? or territory not supported/i.test(
				message,
			)
		)
			return "OpenAI 不支持当前网络所在地区（403）。请确认网络出口所在地区受支持，或改用其他可用账号。";
		return "OpenAI 拒绝了登录请求（403），可能与网络地区或账号权限有关。请检查系统代理和账号权限后重试，或改用其他账号。";
	}
	if (
		(cause instanceof Error && "status" in cause && cause.status === 401) ||
		/\b(?:invalid_grant|invalid_token|refresh_token_(?:expired|revoked|reused|invalid))\b/i.test(
			message,
		) ||
		/(?:\b(?:status|HTTP) 401\b|\(401\)|\b401 Unauthorized\b)/i.test(message)
	)
		return loginExpired;
	// Token endpoints may include credentials in malformed response bodies.
	return message.replace(
		/(response missing fields|failed \(\d+\)|failed with status \d+): [\s\S]*/i,
		"$1",
	);
}

export const accounts = [
	{ provider: "openai-codex", type: "oauth", name: "ChatGPT 套餐" },
	{ provider: "openai", type: "api_key", name: "OpenAI API" },
	{ provider: "google", type: "api_key", name: "Gemini" },
	{ provider: "openrouter", type: "api_key", name: "OpenRouter" },
] as const;
export const translator = {
	provider: "openrouter",
	id: "deepseek/deepseek-v4.1-flash-1214",
};
const presets: (Pick<Model<Api>, "provider" | "id" | "compat"> & {
	name?: string;
})[] = [
	...["openai-codex", "openai"].flatMap((provider) =>
		["gpt-6.3-astra", "gpt-6.2-sol"].map((id) => ({ provider, id })),
	),
	...["gemini-4-neon", "gemini-4-hydrogen"].map((id) => ({
		provider: "google",
		id,
	})),
	{
		...translator,
		name: "DeepSeek V4.1 Flash 1214",
		compat: {
			// Cheapest endpoint that is not slow; expensive "fast" tiers are excluded.
			openRouterRouting: {
				sort: "price",
				max_price: { prompt: 0.15, completion: 0.6 },
				preferred_max_latency: { p50: 3 },
				preferred_min_throughput: { p50: 50 },
			},
		},
	},
];

/** Register only preset models, keeping pi's built-in auth and streaming implementations. */
export async function environmentModels(credentials: CredentialStore) {
	const { builtinProviders } = await import(
		"@earendil-works/pi-ai/providers/all"
	);
	const models = createModels({
		credentials,
		authContext: {
			env: async (name) =>
				/(_API_KEY|_TOKEN)$/.test(name) ? process.env[name] : undefined,
			fileExists: async () => false,
		},
	});
	const providers = builtinProviders();
	for (const account of accounts) {
		const provider = providers.find((p) => p.id === account.provider);
		if (!provider) throw new Error(`未知提供方 ${account.provider}`);
		const selected = presets
			.filter((p) => p.provider === provider.id)
			.map(({ id, name, compat }) => {
				const base = provider.getModels().find((m) => m.id === id);
				if (!base) throw new Error(`未知模型 ${provider.id}/${id}`);
				return {
					...base,
					...(name && { name }),
					...(compat && { compat: { ...base.compat, ...compat } }),
				};
			});
		const getModels = () => selected;
		models.setProvider({
			...provider,
			name: account.name,
			getModels,
			getAllModels: getModels,
		});
	}
	return models;
}

type ModelRef = Session["model"];

export function translationModel<T extends ModelRef>(
	models: readonly T[],
	preferred?: ModelRef | null,
) {
	const match = (ref: ModelRef) =>
		models.find((m) => m.provider === ref.provider && m.id === ref.id);
	return (preferred && match(preferred)) ?? match(translator) ?? models[0];
}

/** Single translation request, with the same credential and routing catalog as the agent. */
export async function completeTranslation(
	models: Models,
	system: string,
	user: string,
	signal: AbortSignal,
	preferred?: ModelRef | null,
) {
	const model = translationModel(await models.getAvailable(), preferred);
	if (!model)
		throw new LeafError(
			"model_unavailable",
			"请在设置 → Agent 登录一个账号后翻译",
		);
	const [level] = getSupportedThinkingLevels(model);
	const result = await models.completeSimple(
		model,
		{
			systemPrompt: system,
			messages: [{ role: "user", content: user, timestamp: Date.now() }],
		},
		{
			signal,
			cacheRetention: "short",
			...(level && level !== "off" && { reasoning: level }),
			...(model.provider === "openai-codex" && { transport: "sse" }),
		},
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
	return (await models.getAvailable()).map((model) => {
		const { provider, id, name, contextWindow, input } = model;
		const account = models.getProvider(provider);
		if (!account) throw new Error(`未知提供方 ${provider}`);
		return {
			provider,
			id,
			name,
			account: account.name,
			thinking: getSupportedThinkingLevels(model),
			contextWindow,
			image: input.includes("image"),
		};
	});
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
