import { setTimeout as pause } from "node:timers/promises";
import { createModels, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { fakeTranslator } from "../../packages/server/src/fakeTranslation.ts";
import { serve } from "../../packages/server/src/index.ts";

const models = createModels(),
	fake = fakeTranslator();
models.setProvider(fake.provider);
fake.setResponses(
	Array.from({ length: 400 }, () => async ({ messages }) => {
		const { direction, items } = JSON.parse(messages.at(-1).content);
		// Keep the post-typing translation out of the primary document's convergence window.
		if (direction === "zh-to-en") await pause(4500);
		return fauxAssistantMessage(
			JSON.stringify(items.map(({ source }) => source)),
		);
	}),
);
const server = await serve(
	process.argv[2],
	0,
	"127.0.0.1",
	undefined,
	undefined,
	models,
);
console.log(server.url.href);
process.once("SIGTERM", server.close);
