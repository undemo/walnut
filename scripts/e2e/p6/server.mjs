import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import {
	createModels,
	fauxAssistantMessage,
	fauxProvider,
	fauxToolCall,
} from "@earendil-works/pi-ai";
import {
	fakeTranslation,
	initial,
} from "../../../packages/server/src/fakeTranslation.ts";
import { serve } from "../../../packages/server/src/index.ts";

const examples = [
	["Timing a Courtyard Echo", "庭院回声的计时"],
	[
		"Two recorders",
		"两台录音机分别朝向相对的墙面。一次木槌敲击会产生清晰的参考脉冲，两支麦克风都能识别该脉冲的到达时间。",
	],
	["The shaded wall", initial],
	[
		"Because the return",
		"反射声比直达声传播得更远，因此在听取信号前，可利用距离筛选候选峰值。敲击点位于直墙中段时，两次到达几乎重叠。我们把几何预测值与实测偏差并列记录，以免将微弱的回声误认为随后出现的响亮声音。",
	],
	[
		"Record the source",
		"保持两个接收器固定，按两个方向记录声源。随旋转消失的峰值可能来自声源组件。即使振幅改变，参考信号的到达时间也应保持一致。",
	],
	[
		"We constructed",
		"我们编制了模拟现场记录，用来区分计时误差和声路判断误差。这些示例均非真实建筑测量。每条记录包含同步敲击、结束敲击、直达声和候选回声。下文差值均按标称采样率 48 kHz 换算为采样点。即使绝对时间不确定，样本序号仍是可复现的坐标。独立回放使用实测间隔与平面镜像声源预测间隔的有符号差值，",
	],
	["A shuttered doorway", "装有百叶窗的门口"],
	[
		"The microphone faced",
		"麦克风朝向一处门口，门上的百叶窗可固定在两个位置。当百叶窗贴平墙面时，回声带有圆弧状的肩峰。将手放在边缘时，肩峰消失，首次上升沿的位置却没有变化。我们记录了上升沿的时间，并把肩峰单独记录。",
	],
	["The brick recess", "砖墙凹槽"],
	["The open arch", "敞开的拱门"],
	["Canvas on the wall", "墙面上的帆布"],
];
function chinese(source, fallback) {
	if (source.startsWith("The case descriptions"))
		return source
			.replace(
				"The case descriptions identify where this simple model fails. For ",
				"案例说明了这个简单模型的局限。对于 ",
			)
			.replace("see Eq.", "见式")
			.replace(
				"Field names and sign conventions are listed in our reconstruction notebook",
				"字段名称与符号约定列在重建笔记",
			);
	for (const [match, zh] of examples) {
		if (!source.includes(match)) continue;
		if (source.startsWith(match)) return zh;
		if (source.startsWith("⟦")) return source.replace(match, zh);
	}
	return fallback.replace(
		/声(?:[ ,.-]+声){3,}/g,
		"我们将测量值与预测值进行比较，记录声源和接收器的相对位置",
	);
}

function translate({ source, target, terms }, fallback) {
	if (!target) {
		if (source === "两台录音机同时开始记录。")
			return "Two recorders start together.";
		if (source === "两个记录仪相对放置。")
			return "Two recorders face one another.";
		if (source.includes("声学")) return source.replace("声学", "Acoustics");
		return chinese(source, fallback);
	}
	if (source.startsWith("Three recorders"))
		return target.replace("两台", "三台");
	if (source.includes("短参考脉冲")) {
		assert.equal(terms[0].en, "reference pulse");
		return target.replace("short reference pulse", "brief reference pulse");
	}
	if (source.includes("模型")) return target.replace("simple", "basic");
	if (source.includes("反射声")) return target.replace("farther", "further");
	if (source.startsWith("Record the source"))
		return target.replace("两个方向", "三个方向");
	if (source.includes("接收器")) return target.replace("fixed", "stationary");
	return fallback;
}
let offline = true,
	invalid = 2;
function agentResponse(last) {
	if (last.role === "toolResult") {
		assert.ok(!last.isError, last.content[0].text);
		return fauxAssistantMessage("已提交两份对应文本，请审阅。");
	}
	const [item] = JSON.parse(last.content[0].text.split("本轮选区：")[1]);
	assert.ok(item.zh && item.paired);
	const insert = last.content[0].text.includes("插入");
	const after = insert
		? `${item.quote}\n\nBoth recorders start together.`
		: item.quote.replace("Two recorders face", "Two recorders point toward");
	const zh = insert
		? `${item.zh}\n\n两台录音机同时开始记录。`
		: item.zh.replace("分别朝向", "分别面向");
	const edit = last.content[0].text.includes("冲突")
		? {
				after: item.quote.replace("Two", "Both"),
				zh: item.zh.replace("两台", "这两台"),
			}
		: { after, zh };
	return fauxAssistantMessage(
		fauxToolCall("propose_edit", { selection: 1, ...edit }),
		{ stopReason: "toolUse" },
	);
}
async function answer({ messages }) {
	const last = messages.at(-1);
	if (Array.isArray(last.content)) return agentResponse(last);
	const user = last.content;
	const { items } = JSON.parse(user);
	const source = items[0].source;
	await sleep(items[0].target ? 220 : 155);
	if (source.includes("离线") && offline) {
		offline = false;
		throw Error("offline");
	}
	if (source.includes("错例") && invalid-- > 0)
		return fauxAssistantMessage('["missing"]');
	const fallback = JSON.parse(fakeTranslation(user));
	return fauxAssistantMessage(
		JSON.stringify(items.map((item, i) => translate(item, fallback[i]))),
	);
}
const models = createModels(),
	fake = fauxProvider({ tokensPerSecond: 100000 });
if (import.meta.main) models.setProvider(fake.provider);
fake.setResponses(Array.from({ length: 150 }, () => answer));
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
