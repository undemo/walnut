import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	fauxAssistantMessage,
	getSupportedThinkingLevels,
	InMemoryCredentialStore,
	ModelsError,
} from "@earendil-works/pi-ai";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
	AgentSession,
	authMessage,
	completeTranslation,
	environmentModels,
	listModels,
} from "./index.ts";

const preset = {
	provider: "openrouter",
	id: "deepseek/deepseek-v4.1-flash-1214",
};
const port = {
	files: { list: vi.fn(), image: vi.fn(), view: vi.fn(), text: vi.fn() },
	blocks: async () => [],
	current: () => null,
	propose: vi.fn(),
};
let root: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "leaf-presets-"));
	vi.stubEnv("OPENROUTER_API_KEY", randomUUID());
});
afterEach(async () => {
	vi.unstubAllEnvs();
	await rm(root, { recursive: true, force: true });
});

test("only credentialed presets are offered", async () => {
	vi.stubEnv("OPENAI_API_KEY", randomUUID());
	vi.stubEnv("GEMINI_API_KEY", randomUUID());
	const store = new InMemoryCredentialStore();
	await store.modify("openai-codex", async () => ({
		type: "oauth",
		access: "x",
		refresh: "y",
		expires: 0,
	}));
	const catalog = await environmentModels(store);
	const available = await listModels(catalog);
	expect(available.map((m) => m.account)).toEqual([
		"ChatGPT 套餐",
		"ChatGPT 套餐",
		"OpenAI API",
		"OpenAI API",
		"Gemini",
		"Gemini",
		"OpenRouter",
	]);
	for (const item of available) {
		const model = catalog.getModel(item.provider, item.id);
		if (!model) throw Error("missing preset");
		expect(item).toMatchObject({
			name: model.name,
			thinking: getSupportedThinkingLevels(model),
			image: model.input.includes("image"),
			contextWindow: model.contextWindow,
		});
	}
	vi.stubEnv("OPENAI_API_KEY", undefined);
	vi.stubEnv("GEMINI_API_KEY", undefined);
	vi.stubEnv("OPENROUTER_API_KEY", undefined);
	const models = await environmentModels(new InMemoryCredentialStore());
	expect(await listModels(models)).toEqual([]);
	await expect(
		AgentSession.create(root, preset, { models, publish: () => {} }),
	).rejects.toMatchObject({ code: "model_unavailable" });
});

test("automatic translation prefers DeepSeek then another signed-in provider", async () => {
	vi.stubEnv("OPENAI_API_KEY", randomUUID());
	const models = await environmentModels(new InMemoryCredentialStore());
	const complete = vi
		.spyOn(models, "completeSimple")
		.mockResolvedValue(fauxAssistantMessage("译文"));
	await completeTranslation(
		models,
		"翻译",
		"text",
		new AbortController().signal,
	);
	expect(complete.mock.calls[0]?.[0]).toMatchObject(preset);
	vi.stubEnv("OPENROUTER_API_KEY", undefined);
	await completeTranslation(
		models,
		"翻译",
		"text",
		new AbortController().signal,
	);
	expect(complete.mock.calls[1]?.[0].provider).toBe("openai");
	vi.stubEnv("OPENAI_API_KEY", undefined);
	await expect(
		completeTranslation(models, "翻译", "text", new AbortController().signal),
	).rejects.toMatchObject({ code: "model_unavailable" });
});
test("explicit translation uses the lowest supported level and Codex SSE", async () => {
	vi.stubEnv("OPENAI_API_KEY", randomUUID());
	vi.stubEnv("GEMINI_API_KEY", randomUUID());
	const store = new InMemoryCredentialStore();
	await store.modify("openai-codex", async () => ({
		type: "oauth",
		access: randomUUID(),
		refresh: randomUUID(),
		expires: Date.now() + 60000,
	}));
	const models = await environmentModels(store);
	const complete = vi
		.spyOn(models, "completeSimple")
		.mockResolvedValue(fauxAssistantMessage("译文"));
	const { signal } = new AbortController();
	for (const model of await listModels(models)) {
		await completeTranslation(models, "翻译", "text", signal, model);
		const last = complete.mock.lastCall;
		expect(last?.[0]).toMatchObject({ provider: model.provider, id: model.id });
		expect(last?.[2]?.reasoning ?? "off").toBe(model.thinking[0]);
		expect(last?.[2]?.signal).toBe(signal);
		if (model.provider === "openai-codex")
			expect(last?.[2]?.transport).toBe("sse");
	}
});

test("Codex 403 distinguishes region errors without exposing the response", () => {
	const message = "OpenAI Codex token exchange failed (403): ";
	expect(
		authMessage(new Error(`${message}unsupported_country_region_territory`)),
	).toContain("不支持当前网络所在地区");
	const privateBody = randomUUID();
	const generic = authMessage(
		new ModelsError("oauth", "OAuth login", {
			cause: new Error(message + privateBody),
		}),
	);
	expect(generic).toContain("检查系统代理");
	expect(generic).not.toContain(privateBody);
});

test("only rejected credentials request a new login before starting a run", async () => {
	const models = await environmentModels(new InMemoryCredentialStore());
	const session = await AgentSession.create(root, preset, {
		models,
		publish: vi.fn(),
	});
	const auth = vi.spyOn(models, "getAuth");
	const expired = "账号登录已失效，请在 设置 → Agent 重新登录";
	for (const [detail, expected] of [
		['failed (400): {"error":"invalid_grant"}', expired],
		['failed (400): {"error":{"code":"refresh_token_revoked"}}', expired],
		["failed (401): unauthorized", expired],
		["failed (503): upstream", "OAuth refresh: failed (503)"],
		[
			'response missing fields: {"access_token":"private"}',
			"OAuth refresh: response missing fields",
		],
	] as const) {
		auth.mockRejectedValueOnce(
			new ModelsError("oauth", "OAuth refresh", { cause: new Error(detail) }),
		);
		await expect(session.prompt("你好", [], port)).rejects.toMatchObject({
			code: "model_unavailable",
			message: expected,
		});
	}
	for (const error of [
		new ModelsError("auth", "credential store unavailable"),
		new ModelsError("oauth", "OAuth auth derivation failed", {
			cause: new Error("Cannot find module /build/openai-codex.js"),
		}),
		new Error("network"),
	]) {
		auth.mockRejectedValueOnce(error);
		await expect(session.prompt("你好", [], port)).rejects.toMatchObject({
			code: "model_unavailable",
			message: error.message,
		});
	}
});
test("a removed OpenRouter model is read-only even with valid credentials", async () => {
	const catalog = builtinModels({
		authContext: {
			env: async (name) => process.env[name],
			fileExists: async () => false,
		},
	});
	const other = catalog.getModels("openrouter").find((m) => m.id !== preset.id);
	if (!other) throw Error("expected another built-in OpenRouter model");
	const model = { provider: other.provider, id: other.id };
	const publish = () => {};
	const original = await AgentSession.create(root, model, {
		models: catalog,
		publish,
	});
	const runtime = {
		models: await environmentModels(new InMemoryCredentialStore()),
		publish,
	};
	await expect(AgentSession.create(root, model, runtime)).rejects.toMatchObject(
		{ code: "model_unavailable" },
	);
	const [restored] = await AgentSession.load(root, runtime);
	expect(restored?.session).toEqual(original.session);
	await expect(restored?.prompt("继续", [], port)).rejects.toMatchObject({
		code: "model_unavailable",
	});
});

test("pi routes to cheap fast endpoints with reasoning off", async () => {
	const models = await environmentModels(new InMemoryCredentialStore());
	const stream = models.streamSimple.bind(models);
	let payload: unknown;
	const fetch = vi.fn();
	vi.spyOn(models, "streamSimple").mockImplementation((m, c, o) =>
		stream(m, c, {
			...o,
			fetch,
			onPayload(body) {
				payload = body;
				throw Error("offline payload inspection");
			},
		}),
	);
	const session = await AgentSession.create(root, preset, {
		models,
		publish: () => {},
	});
	await session.prompt("你好", [], port);
	await session.waitForIdle();
	expect(fetch).not.toHaveBeenCalled();
	expect(payload).toMatchObject({
		model: preset.id,
		provider: { sort: "price", max_price: { prompt: 0.15, completion: 0.6 } },
		reasoning: { effort: "none" },
		max_completion_tokens: models.getModel(preset.provider, preset.id)
			?.maxTokens,
	});
});
