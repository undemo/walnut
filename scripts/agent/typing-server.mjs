import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import { serve } from "../../packages/server/src/index.ts";

const models = createModels();
const fake = fauxProvider({ tokensPerSecond: 35 });
fake.setResponses([
	fauxAssistantMessage(fauxToolCall("outline", {}), { stopReason: "toolUse" }),
	fauxAssistantMessage("试验中持续比对各断面的测量结果。".repeat(450)),
]);
models.setProvider(fake.provider);
const service = await serve(
	process.argv[2],
	0,
	"127.0.0.1",
	undefined,
	undefined,
	models,
);
console.log(service.url.href);
process.once("SIGTERM", service.close);
