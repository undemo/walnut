import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtinModels } from "@earendil-works/pi-ai/providers/all";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AgentSession, environmentModels, listModels } from "./index.ts";

const preset = {
	provider: "openrouter",
	id: "deepseek/deepseek-v4.1-flash-1017",
};
const port = {
	files: { list: vi.fn(), image: vi.fn(), text: vi.fn() },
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
	expect(await listModels(await environmentModels())).toEqual([
		{ ...preset, name: "DeepSeek V4.1 Flash · Pearl Research" },
	]);
	vi.stubEnv("OPENROUTER_API_KEY", undefined);
	const models = await environmentModels();
	expect(await listModels(models)).toEqual([]);
	await expect(
		AgentSession.create(root, preset, { models, publish: () => {} }),
	).rejects.toMatchObject({ code: "model_unavailable" });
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
	const runtime = { models: await environmentModels(), publish };
	await expect(AgentSession.create(root, model, runtime)).rejects.toMatchObject(
		{ code: "model_unavailable" },
	);
	const [restored] = await AgentSession.load(root, runtime);
	expect(restored?.session).toEqual(original.session);
	await expect(restored?.prompt("继续", [], port)).rejects.toMatchObject({
		code: "model_unavailable",
	});
});

test("pi sends only Pearl Research with reasoning off", async () => {
	const models = await environmentModels();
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
		provider: { only: ["pearl-research"], allow_fallbacks: false },
		reasoning: { effort: "none" },
		max_completion_tokens: models.getModel(preset.provider, preset.id)
			?.maxTokens,
	});
});
