import { InMemoryCredentialStore } from "@earendil-works/pi-ai";
import { environmentModels } from "@leaf/agent";
import { expect, test } from "vitest";
import { AccountsService } from "./accounts.ts";

test("Codex SSE headers expose active windows until logout", async () => {
	const credentials = new InMemoryCredentialStore();
	const accounts = new AccountsService(
		await environmentModels(credentials),
		credentials,
	);
	const provider = "openai-codex";
	const headers = {
		"x-codex-primary-reset-after-seconds": "579310",
		"x-codex-primary-reset-at": "1797899262",
		"x-codex-primary-used-percent": "6",
		"x-codex-primary-window-minutes": "10080",
		"x-codex-secondary-reset-after-seconds": "0",
		"x-codex-secondary-reset-at": "",
		"x-codex-secondary-used-percent": "0",
		"x-codex-secondary-window-minutes": "0",
	};
	expect(await accounts.quota(provider)).toBeNull();
	accounts.recordQuota(provider, headers);
	const weekly = { minutes: 10080, usedPercent: 6, resetsAt: 1797899262000 };
	expect(await accounts.quota(provider)).toEqual({
		kind: "plan",
		windows: [weekly],
	});
	expect(await accounts.quota("openai")).toBeNull();
	accounts.recordQuota(provider, {
		...headers,
		"x-codex-secondary-window-minutes": "300",
		"x-codex-secondary-used-percent": "38",
		"x-codex-secondary-reset-at": "1797337952",
	});
	expect(await accounts.quota(provider)).toEqual({
		kind: "plan",
		windows: [
			weekly,
			{ minutes: 300, usedPercent: 38, resetsAt: 1797337952000 },
		],
	});
	await accounts.logout(provider);
	expect(await accounts.quota(provider)).toBeNull();
});
