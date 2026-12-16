import {
	applyLayout,
	pairMismatch,
	protect,
	type Segment,
	sameStructure,
	segments,
} from "@leaf/bilingual";
import { NativeBlocks } from "@leaf/native";
import { block, LeafError, type TextRange } from "@leaf/protocol";

const names = {
	environment: "环境",
	caption: "图注（\\caption）",
	heading: "标题",
	equation: "公式",
	paragraph: "正文",
	"list-item": "列表项",
};

function invalid(message: string): never {
	throw new LeafError("invalid_structure", message);
}

export function inside(parts: Segment[], { from, to }: TextRange) {
	return parts.filter((b) => b.range.from >= from && b.range.to <= to);
}

export function replace(text: string, { from, to }: TextRange, insert: string) {
	return text.slice(0, from) + insert + text.slice(to);
}

function describe(parts: Segment[]) {
	return `${parts.length} 块（${parts.map((p) => names[p.kind]).join("+")}）`;
}

export async function translation(
	root: string,
	text: string,
	zh: string | undefined,
	before: Segment[],
	translated: Segment[],
) {
	const index = await NativeBlocks.open(root, []);
	async function parse(path: string, value: string, language: string) {
		if (value.length > 4096) invalid(`${language}超过 4096 码元，请缩短改写。`);
		if (!protect(value).complete || /⟦\d+⟧/u.test(value))
			invalid(`${language}的 LaTeX 结构不完整或含占位符，请保留真实命令。`);
		await index.update([{ path, text: value }], []);
		return segments(block.array().parse(await index.blocks(path)), value);
	}
	const english = await parse("en.tex", text, "英文");
	const result = zh ?? applyLayout(text, english, before, translated);
	if (result === undefined)
		invalid(
			"涉及正文或无法直接同步排版，请用 read_blocks 传 zh:true 读取，并提交完整中文块 zh（含图注等子块）。",
		);
	const chinese = await parse("zh.tex", result, "中文");
	if (english.length !== chinese.length)
		invalid(
			`中英文段数不同，英文 ${describe(english)}，中文 ${describe(chinese)}。请按相同顺序保留各块。`,
		);
	for (const [i, en] of english.entries()) {
		const cn = chinese[i];
		const where = `第 ${i + 1} 块`;
		if (!cn) invalid(`中文缺少${where}${names[en.kind]}。`);
		const mismatch = pairMismatch(en, cn);
		if (mismatch === "kind")
			invalid(`${where}英文是${names[en.kind]}，中文是${names[cn.kind]}。`);
		if (mismatch === "copy")
			invalid(
				`${where}${names[en.kind]}的复制内容不同，请保持两侧排版和非译文内容一致。`,
			);
		if (!sameStructure(en.text, cn.text))
			invalid(
				`${where}${names[en.kind]}的公式、引用或命令不同，请保留相同标记和花括号结构。`,
			);
	}
	return result;
}
