import { type AuthPrompt, accounts, type CredentialStore } from "@leaf/agent";
import {
	type Account,
	LeafError,
	type LoginStep,
	loginStep,
	type Quota,
} from "@leaf/protocol";
import { z } from "zod";
import type { Catalog } from "./agent.ts";

const numeric = z.coerce.number();
const keyInfo = z.object({
	data: z.object({ usage: z.number(), limit_remaining: z.number().nullable() }),
});
type Login = { controller: AbortController; answer?: (text: string) => void };

async function ask(
	login: Login,
	prompt: AuthPrompt,
	emit: (step: LoginStep) => void,
) {
	const { signal } = login.controller;
	const cancel = prompt.signal
		? AbortSignal.any([signal, prompt.signal])
		: signal;
	cancel.throwIfAborted();
	const reply = Promise.withResolvers<string>();
	login.answer = reply.resolve;
	const abort = () => reply.reject(cancel.reason);
	cancel.addEventListener("abort", abort, { once: true });
	try {
		const step =
			prompt.type === "select"
				? prompt
				: { ...prompt, type: "prompt", kind: prompt.type };
		emit(loginStep.parse(step));
		return await reply.promise;
	} finally {
		cancel.removeEventListener("abort", abort);
		delete login.answer;
	}
}

/** A provider has at most one active login and one unanswered prompt. */
export class AccountsService {
	private readonly catalog: Catalog;
	private readonly credentials: CredentialStore;
	private readonly active = new Map<string, Login>();
	private readonly plans = new Map<string, Quota>();
	constructor(catalog: Catalog, credentials: CredentialStore) {
		this.catalog = catalog;
		this.credentials = credentials;
	}
	recordQuota = (provider: string, headers: Record<string, string>) => {
		if (!("x-codex-primary-window-minutes" in headers)) return;
		const windows = ["x-codex-primary", "x-codex-secondary"].flatMap(
			(prefix) => {
				const minutes = numeric.parse(headers[`${prefix}-window-minutes`]);
				// Codex reports a zero-length secondary window on weekly-only plans.
				if (minutes === 0) return [];
				return [
					{
						minutes,
						usedPercent: numeric.parse(headers[`${prefix}-used-percent`]),
						resetsAt: 1000 * numeric.parse(headers[`${prefix}-reset-at`]),
					},
				];
			},
		);
		this.plans.set(provider, { kind: "plan", windows });
	};
	async quota(provider: string): Promise<Quota | null> {
		if (provider !== "openrouter") return this.plans.get(provider) ?? null;
		try {
			const key = (await this.catalog.getAuth(provider))?.auth.apiKey;
			if (!key) throw new Error("请先登录 OpenRouter");
			const response = await fetch("https://openrouter.ai/api/v1/key", {
				headers: { Authorization: `Bearer ${key}` },
			});
			if (!response.ok) throw new Error(await response.text());
			const { data } = keyInfo.parse(await response.json());
			return {
				kind: "balance",
				remaining: data.limit_remaining,
				used: data.usage,
			};
		} catch (error) {
			throw new LeafError(
				"model_unavailable",
				error instanceof Error ? error.message : String(error),
			);
		}
	}
	async list() {
		const saved = await this.credentials.list();
		const available = await this.catalog.getAvailable();
		return accounts.map(
			(a): Account => ({
				...a,
				state: saved.some((c) => c.providerId === a.provider)
					? "signed_in"
					: available.some((m) => m.provider === a.provider)
						? "env"
						: "none",
			}),
		);
	}
	logout(provider: string) {
		this.active.get(provider)?.controller.abort();
		this.plans.delete(provider);
		return this.catalog.logout(provider);
	}
	answer(provider: string, text: string) {
		const pending = this.active.get(provider);
		if (!pending?.answer) throw new Error("没有待回答的登录提示");
		pending.answer(text);
		delete pending.answer;
	}
	async login(
		{ provider, type }: (typeof accounts)[number],
		controller: AbortController,
		emit: (step: LoginStep) => void,
	) {
		this.active.get(provider)?.controller.abort();
		const pending: Login = { controller };
		this.active.set(provider, pending);
		const { signal } = controller;
		try {
			await this.catalog.login(provider, type, {
				signal,
				notify: (event) =>
					emit(
						loginStep.parse(
							event.type === "progress" ? { ...event, type: "info" } : event,
						),
					),
				prompt: (prompt) => ask(pending, prompt, emit),
			});
			this.plans.delete(provider);
			emit({ type: "done" });
		} catch (error) {
			emit({
				type: "failed",
				message: error instanceof Error ? error.message : String(error),
			});
		} finally {
			if (this.active.get(provider) === pending) this.active.delete(provider);
		}
	}
}
