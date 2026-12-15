import { type AuthPrompt, accounts, type CredentialStore } from "@leaf/agent";
import { type Account, type LoginStep, loginStep } from "@leaf/protocol";
import type { Catalog } from "./agent.ts";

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
	constructor(catalog: Catalog, credentials: CredentialStore) {
		this.catalog = catalog;
		this.credentials = credentials;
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
