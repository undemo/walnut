import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { fileCredentials } from "./index.ts";

let root: string;
let path: string;
beforeEach(async () => {
	root = await mkdtemp(join(tmpdir(), "leaf-credentials-"));
	path = join(root, "credentials.json");
});
afterEach(async () => {
	await rm(root, { recursive: true, force: true });
});

test("persists credentials and provider metadata privately", async () => {
	const store = fileCredentials(path);
	const value = {
		type: "oauth",
		refresh: "secret",
		access: "token",
		expires: 42,
		accountId: "test",
	} as const;
	await store.modify("openai-codex", async () => value);
	expect((await stat(path)).mode & 0o777).toBe(0o600);
	const fresh = fileCredentials(path);
	expect(await fresh.read("openai-codex")).toEqual(value);
	expect(await fresh.list()).toEqual([
		{ providerId: "openai-codex", type: "oauth" },
	]);
	await fresh.delete("openai-codex");
	expect(await fileCredentials(path).list()).toEqual([]);
});
test("rejects invalid JSON", async () => {
	await writeFile(path, "{");
	expect(() => fileCredentials(path)).toThrow(SyntaxError);
});
test("serializes a provider without discarding unrelated updates", async () => {
	const store = fileCredentials(path);
	const gate = Promise.withResolvers<void>();
	const first = store.modify("a", async () => {
		await gate.promise;
		return { type: "api_key", key: "1" };
	});
	const second = store.modify("a", async (current) => {
		expect(current).toEqual({ type: "api_key", key: "1" });
		return { type: "api_key", key: "2" };
	});
	await store.modify("b", async () => ({ type: "api_key", key: "b" }));
	gate.resolve();
	await Promise.all([first, second]);
	const fresh = fileCredentials(path);
	expect(await fresh.read("a")).toMatchObject({ key: "2" });
	expect(await fresh.read("b")).toMatchObject({ key: "b" });
});
