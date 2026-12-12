import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
	createModels,
	fauxProvider,
	fauxToolCall,
	fauxAssistantMessage as reply,
} from "@earendil-works/pi-ai";
import { serve } from "../../../packages/server/src/index.ts";

const project = process.argv[2];
const models = createModels();
const fake = fauxProvider({
	tokensPerSecond: 85,
	tokenSize: { min: 2, max: 3 },
});
models.setProvider(fake.provider);
const call = (name, args) =>
	reply(fauxToolCall(name, args), { stopReason: "toolUse" });
const edit = (after) =>
	call("propose_edit", {
		selection: 1,
		after,
		rationale: "删去冗余表述，保留测量含义。",
	});
const done = () => reply("已提出修改，请审阅后决定是否采用。");
function record(step, respond) {
	return ({ messages }) => {
		const system = messages[0];
		const results = messages
			.filter((m) => m.role === "toolResult")
			.map((m) => m.content[0].text);
		const user = messages.find((m) => m.role === "user").content;
		console.log(
			JSON.stringify({
				step,
				prompt: system.content.length,
				tools: JSON.stringify(system.toolsAdded).length,
				user: typeof user === "string" ? user.length : user[0].text.length,
				results: results.map((s) => s.length),
			}),
		);
		return respond(results.length ? JSON.parse(results.at(-1)).items : []);
	};
}
const first = [
	record(2, () => edit("为判断是否需调整仪器，另从无波峰的复测段估计慢变项。")),
	record(2, done),
	edit("背景水位一旦被当作"),
	done(),
	record(5, () => call("outline", {})),
	record(5, (items) => {
		const chapter = items.filter((i) => i.kind === "heading")[2];
		assert.ok(chapter.n > 0 && chapter.title.includes("横向布点"));
		return call("read_blocks", { ids: [chapter.id] });
	}),
	record(5, (items) => {
		const text = items.find((i) => i.text.includes("靠岸容易作业"));
		assert.ok(text && items.some((i) => i.text.includes("断面加权")));
		return reply(`第三节 **横向布点** 讨论如何选择测点。

1. [岸边采样](${text.id}) 容易偏向浅水。
2. 用 *断面加权* 减少偏差。

| 内容 | 源文件 |
| --- | --- |
| 横向布点 | \`sections/study3.tex\` |

> 图见 \`figures/profile.png\`。

[已失效](leaf:block/b_00000000000000000000000000)`);
	}),
	edit("泵启动时的振动"),
	done(),
];
const next = [
	edit("按净变化符号计"),
	reply("接下来核对第二处。".repeat(350)),
	edit("泵启动引发的振动"),
	done(),
	edit("按净变化符号计"),
	done(),
];
fake.setResponses(existsSync(join(project, ".leaf/sessions")) ? next : first);
const service = await serve(
	project,
	0,
	"127.0.0.1",
	undefined,
	undefined,
	models,
);
console.log(service.url.href);
process.once("SIGTERM", service.close);
