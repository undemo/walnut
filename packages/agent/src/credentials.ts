import { randomUUID } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { dirname } from "node:path";
import { locks } from "node:worker_threads";
import type { Credential, CredentialStore } from "@earendil-works/pi-ai";
import { z } from "zod";

const credential = z.discriminatedUnion("type", [
	z.looseObject({
		type: z.literal("oauth"),
		access: z.string(),
		refresh: z.string(),
		expires: z.number(),
	}),
	z.looseObject({ type: z.literal("api_key"), key: z.string() }),
]);

/** Serialize refreshes per provider. The small shared snapshot commits synchronously. */
export function fileCredentials(path: string): CredentialStore {
	const saved = existsSync(path)
		? z
				.record(z.string(), credential)
				.parse(JSON.parse(readFileSync(path, "utf8")))
		: {};
	let entries = new Map<string, Credential>(Object.entries(saved));
	function commit(next: Map<string, Credential>) {
		mkdirSync(dirname(path), { recursive: true });
		const temp = `${path}.${randomUUID()}`;
		writeFileSync(temp, JSON.stringify(Object.fromEntries(next)), {
			mode: 0o600,
			flag: "wx",
		});
		renameSync(temp, path);
		entries = next;
	}
	return {
		async read(id) {
			return entries.get(id);
		},
		async list() {
			return Array.from(entries, ([providerId, { type }]) => ({
				providerId,
				type,
			}));
		},
		modify(id, fn, options = {}) {
			return locks.request(`${path}/${id}`, options, async () => {
				const current = entries.get(id);
				const value = await fn(current);
				options.signal?.throwIfAborted();
				if (value) commit(new Map(entries).set(id, value));
				return value ?? current;
			});
		},
		delete(id, options = {}) {
			return locks.request(`${path}/${id}`, options, () => {
				const next = new Map(entries);
				if (next.delete(id)) commit(next);
			});
		},
	};
}
