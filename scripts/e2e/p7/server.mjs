import assert from "node:assert/strict";
import {
	createModels,
	fauxProvider,
	fauxToolCall,
	fauxAssistantMessage as reply,
} from "@earendil-works/pi-ai";
import { fakeTranslation } from "../../../packages/server/src/fakeTranslation.ts";
import { serve } from "../../../packages/server/src/index.ts";

const call = (name, args) =>
	reply(fauxToolCall(name, args), { stopReason: "toolUse" });
function propose(items, path) {
	const block = items.find(
		(i) =>
			i.text.startsWith("The floor reflection") ||
			i.text.startsWith("We move a rectangular"),
	);
	assert.ok(block);
	const zh = items.find((i) => i.lang === "zh" && i.id === block.id);
	const caption = zh
		? "Pulse integration window"
		: "Ground reflection at a low microphone";
	const label = zh ? "pulse-window" : "microphone-height";
	const figure = String.raw`

\begin{figure}[htbp]
  \centering
  \includegraphics[width=0.9\linewidth]{${path}}
  \caption{${caption}}
  \label{fig:${label}}
\end{figure}`;
	return call("propose_edit", {
		blockId: block.id,
		after: block.text + figure,
		...(zh ? { zh: zh.text + figure.replace(caption, "脉冲积分窗口") } : {}),
	});
}
function answer({ messages }) {
	const last = messages.at(-1);
	if (typeof last.content === "string")
		return reply(fakeTranslation(last.content));
	const input = messages.findLast((m) => m.role === "user").content[0].text;
	const [image] = JSON.parse(input.split("本轮文件：")[1].split("\n")[0]);
	const { path } = image;
	assert.ok(
		image.width && image.height && image.bytes && !input.includes("base64"),
	);
	if (last.role === "user") return call("list_dir", { path: "figures" });
	assert.ok(!last.isError, last.content[0].text);
	const text = last.content[0].text;
	switch (last.toolName) {
		case "list_dir":
			assert.ok(text.includes(path));
			return call("image_info", { path });
		case "image_info":
			assert.equal(JSON.parse(text).width, image.width);
			return call("read_file", { path: "main.tex" });
		case "read_file":
			assert.ok(text.includes("graphicx"));
			return call("outline", {});
		case "outline": {
			const { items, next } = JSON.parse(text);
			const title = path.endsWith(".png") ? "Microphone" : "Window Length";
			const section = items.find((i) => i.title.includes(title));
			if (!section && next) return call("outline", next);
			return call("read_blocks", { ids: [section.id], zh: true });
		}
		case "read_blocks":
			return propose(JSON.parse(text).items, path);
		default:
			return reply("已提交插图建议，请审阅。");
	}
}
const models = createModels(),
	fake = fauxProvider({ tokensPerSecond: 100000 });
models.setProvider(fake.provider);
fake.setResponses(Array.from({ length: 180 }, () => answer));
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
