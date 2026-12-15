import { z } from "zod";
import { HttpClient } from "./http.ts";

const account = z.object({
	provider: z.string(),
	name: z.string(),
	type: z.enum(["api_key", "oauth"]),
	state: z.enum(["signed_in", "env", "none"]),
});
export type Account = z.infer<typeof account>;
const message = z.string();
const url = z.httpUrl();
export const loginStep = z.discriminatedUnion("type", [
	z.object({
		type: z.literal("info"),
		message,
		links: z.array(z.object({ url, label: z.string().optional() })).optional(),
	}),
	z.object({
		type: z.literal("auth_url"),
		url,
		instructions: z.string().optional(),
	}),
	z.object({
		type: z.literal("device_code"),
		userCode: z.string(),
		verificationUri: url,
	}),
	z.object({
		type: z.literal("prompt"),
		kind: z.enum(["text", "secret", "manual_code"]),
		message,
		placeholder: z.string().optional(),
	}),
	z.object({
		type: z.literal("select"),
		message,
		options: z.array(
			z.object({
				id: z.string(),
				label: z.string(),
				description: z.string().optional(),
			}),
		),
	}),
	z.object({ type: z.literal("done") }),
	z.object({ type: z.literal("failed"), message }),
]);
export type LoginStep = z.infer<typeof loginStep>;
export const loginAnswer = z.strictObject({ text: z.string().trim().min(1) });

/** Closing the returned stream cancels the pending provider login. */
export class AccountsClient extends HttpClient {
	constructor(address: URL) {
		super(address, "/accounts");
	}
	async list(signal?: AbortSignal) {
		return z
			.object({ accounts: account.array() })
			.parse(await this.request("", { signal: signal ?? null })).accounts;
	}
	login(provider: string, onStep: (step: LoginStep) => void) {
		const stream = new EventSource(this.url(`/${provider}/login`));
		stream.onmessage = (event) => {
			const step = loginStep.parse(JSON.parse(event.data));
			if (step.type === "done" || step.type === "failed") stream.close();
			onStep(step);
		};
		stream.onerror = () => {
			stream.close();
			onStep({ type: "failed", message: "登录连接已断开" });
		};
		return stream;
	}
	async answer(provider: string, text: string) {
		await this.request(`/${provider}/answer`, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text }),
		});
	}
	async logout(provider: string) {
		await this.request(`/${provider}`, { method: "DELETE" });
	}
}
