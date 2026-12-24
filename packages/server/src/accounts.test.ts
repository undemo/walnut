import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as agent from "@leaf/agent";
import {
	AccountsClient,
	LibraryClient,
	loginStep,
	RpcClient,
} from "@leaf/protocol";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { serve } from "./index.ts";

let root: string;
let server: Awaited<ReturnType<typeof serve>>;
beforeEach(async () => {
	root = await mkdtemp("/tmp/accounts-");
});
afterEach(async () => {
	await server.close();
	await rm(root, { recursive: true, force: true });
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
});

async function login(provider: string) {
	const url = new URL(server.url);
	url.pathname = `/accounts/${provider}/login`;
	const response = await fetch(url);
	expect(response.headers.get("content-type")).toBe("text/event-stream");
	return response;
}
async function steps(response: Response) {
	return (await response.text())
		.trim()
		.split("\n\n")
		.map((line) => loginStep.parse(JSON.parse(line.slice(6))));
}

test("a library shares translation selection across restarts and falls back on logout", async () => {
	vi.stubEnv("OPENROUTER_API_KEY", randomUUID());
	server = await serve(root);
	const client = new AccountsClient(server.url);
	const response = await login("google");
	await client.answer("google", randomUUID());
	expect((await steps(response)).at(-1)?.type).toBe("done");
	const { models, automatic } = await client.translator();
	expect(automatic).toEqual(agent.translator);
	const selected = models.find((m) => m.provider === "google");
	if (!selected) throw Error("missing Gemini");
	const ref = { provider: selected.provider, id: selected.id };
	await client.translator(ref);
	await server.close();
	server = await serve(root);
	const next = new AccountsClient(server.url);
	expect((await next.translator()).selected).toEqual(ref);
	await next.logout("google");
	expect(await next.translator()).toMatchObject({
		selected: null,
		automatic: agent.translator,
	});
	await expect(next.translator(ref)).rejects.toThrow("不可用");
});
test("single papers keep credentials outside the manuscript and share them with RPC", async () => {
	vi.stubEnv("HOME", root);
	const paper = await mkdtemp(`${root}/paper-`);
	await writeFile(
		join(paper, "main.tex"),
		"\\documentclass{article}\\begin{document}Test\\end{document}",
	);
	server = await serve(paper);
	const client = new AccountsClient(server.url);
	const response = await login("openrouter");
	await client.answer("openrouter", "local-test-key");
	expect((await steps(response)).at(-1)?.type).toBe("done");
	const stored = agent.fileCredentials(
		join(root, ".config", "walnut", "credentials.json"),
	);
	expect(await stored.list()).toEqual([
		{ providerId: "openrouter", type: "api_key" },
	]);
	const rpc = new RpcClient(server.url);
	try {
		expect((await rpc.call("agent.listModels", {})).models).toContainEqual(
			expect.objectContaining(agent.translator),
		);
		const get = vi
			.spyOn(globalThis, "fetch")
			.mockResolvedValueOnce(
				Response.json({ data: { limit_remaining: 3.12, usage: 1.88 } }),
			)
			.mockResolvedValueOnce(
				Response.json({ data: { limit_remaining: null, usage: 5 } }),
			)
			.mockResolvedValueOnce(new Response("invalid key", { status: 401 }));
		const balance = () => rpc.call("agent.quota", { provider: "openrouter" });
		expect(await rpc.call("agent.quota", { provider: "google" })).toEqual({
			quota: null,
		});
		expect(await balance()).toEqual({
			quota: { kind: "balance", remaining: 3.12, used: 1.88 },
		});
		expect(get).toHaveBeenCalledWith("https://openrouter.ai/api/v1/key", {
			headers: { Authorization: "Bearer local-test-key" },
		});
		expect(await balance()).toEqual({
			quota: { kind: "balance", remaining: null, used: 5 },
		});
		await expect(balance()).rejects.toThrow("invalid key");
	} finally {
		rpc.socket.close();
	}
});
test("streams OAuth interactions, cancels stale requests and removes credentials", async () => {
	const provider = "openai-codex";
	const signals: AbortSignal[] = [];
	const build = agent.environmentModels;
	vi.spyOn(agent, "environmentModels").mockImplementationOnce(
		async (credentials) => {
			const models = await build(credentials);
			const base = models.getProvider(provider);
			if (!base?.auth.oauth) throw Error("missing OAuth provider");
			models.setProvider({
				...base,
				auth: {
					oauth: {
						...base.auth.oauth,
						async login({ notify, prompt, signal }) {
							signals.push(signal);
							notify({
								type: "device_code",
								verificationUri: "https://example.org",
								userCode: "ABC",
							});
							const id = await prompt({
								type: "select",
								message: "选择",
								options: [{ id: "yes", label: "是" }],
							});
							if (id !== "yes") throw Error("wrong answer");
							return {
								type: "oauth",
								access: "secret",
								refresh: "refresh",
								expires: 1,
							};
						},
					},
				},
			});
			return models;
		},
	);
	server = await serve(root);
	const client = new AccountsClient(server.url);
	expect((await fetch(new URL("/accounts", server.url))).status).toBe(403);
	const abandoned = await login(provider);
	await abandoned.body?.cancel();
	await vi.waitFor(() => expect(signals[0]?.aborted).toBe(true));
	const old = await login(provider);
	const current = await login(provider);
	expect(signals[1]?.aborted).toBe(true);
	expect((await steps(old)).at(-1)?.type).toBe("failed");
	await client.answer(provider, "yes");
	expect((await steps(current)).map((step) => step.type)).toEqual([
		"device_code",
		"select",
		"done",
	]);
	expect((await client.list())[0]?.state).toBe("signed_in");
	await client.logout(provider);
	expect((await client.list())[0]?.state).toBe("none");
	const failed = await login(provider);
	await client.answer(provider, "no");
	expect((await steps(failed)).at(-1)).toEqual({
		type: "failed",
		message: "wrong answer",
	});
});

test("Gemini API key persists across restarts without appearing in account data", async () => {
	vi.stubEnv("OPENAI_API_KEY", "env-secret");
	server = await serve(root);
	const client = new AccountsClient(server.url);
	expect((await client.list())[1]?.state).toBe("env");
	const response = await login("google");
	await client.answer("google", "test-secret");
	expect(await steps(response)).toMatchObject([
		{ type: "prompt", kind: "secret" },
		{ type: "done" },
	]);
	expect(
		(await new LibraryClient(server.url).models()).filter(
			(m) => m.provider === "google",
		),
	).toHaveLength(2);
	await server.close();
	server = await serve(root);
	const url = new URL(server.url);
	url.pathname = "/accounts";
	const result = await (await fetch(url)).text();
	expect(result).not.toContain("secret");
	expect((await new AccountsClient(server.url).list())[2]?.state).toBe(
		"signed_in",
	);
});
