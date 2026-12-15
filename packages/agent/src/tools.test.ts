import { randomUUID } from "node:crypto";
import { blockId, filePath, patchId } from "@leaf/protocol";
import type { SourceBlock, WorkspacePort } from "@leaf/workspace-port";
import { expect, test, vi } from "vitest";
import { systemPrompt } from "./context.ts";
import { diagnostics, outline, ReadSet, search } from "./queries.ts";
import { paperTools } from "./tools.ts";

const path = filePath.parse("sections/study3.tex");
const blocks: SourceBlock[] = Array.from({ length: 80 }, (_, i) => ({
	path,
	id: blockId.parse(`b_${String(i).padStart(26, "0")}`),
	kind: "paragraph",
	text: `靠岸${i}。${"原文".repeat(100)}`,
}));
const first = blocks[0] as SourceBlock;
const proposal = patchId.parse(randomUUID());

function fixture() {
	const port: WorkspacePort = {
		files: { list: vi.fn(), image: vi.fn(), view: vi.fn(), text: vi.fn() },
		blocks: vi.fn(async () => blocks),
		current: () => null,
		propose: vi.fn(async () => proposal),
	};
	const tools = paperTools(port, []);
	const call = (name: string, args: object) => {
		const t = tools.find((t) => t.name === name);
		if (!t) throw new Error(name);
		return t.execute("test", args);
	};
	return { tools, port, call };
}

test("only public project paths reach the read-only file tools", async () => {
	const { call, port, tools } = fixture();
	expect(tools.map((t) => t.name)).toEqual([
		"outline",
		"read_blocks",
		"search",
		"propose_edit",
		"compile_status",
		"list_dir",
		"read_file",
		"image_info",
	]);
	for (const t of tools) {
		for (const path of [
			"../secret",
			"/etc/passwd",
			".leaf/sessions",
			"C:\\secret",
		]) {
			const result = await call(t.name, { path });
			expect(result.isError).toBe(true);
			expect(JSON.stringify(result.content).length).toBeLessThan(256);
		}
	}
	expect(port.blocks).not.toHaveBeenCalled();
	for (const read of Object.values(port.files))
		expect(read).not.toHaveBeenCalled();
	expect((await call("read_blocks", { ids: ["../../secret"] })).isError).toBe(
		true,
	);
	expect(
		(await call("read_blocks", { ids: ["b_00000000000000000000000999"] }))
			.isError,
	).toBe(true);
	expect(port.propose).not.toHaveBeenCalled();
});

test("file tools paginate complete JSON without authorizing text edits", async () => {
	const { port, call } = fixture();
	const names = Array.from({ length: 85 }, (_, i) =>
		filePath.parse(`sections/${"long".repeat(12)}${i}.tex`),
	);
	port.files.list = () => names.map((path) => ({ path, kind: "file" }));
	const source = '📝\\begin{"声"}\n'.repeat(600);
	port.files.text = () => source;
	const pages = async (name: string, args: object, max: number) => {
		let next: object | undefined = args;
		const paths: string[] = [];
		let text = "";
		while (next) {
			const result = await call(name, next);
			const first = result.content[0];
			if (first?.type !== "text" || result.isError)
				throw Error("unexpected tool result");
			expect(first.text.length).toBeLessThanOrEqual(max);
			const part: { items?: { path: string }[]; text?: string; next?: object } =
				JSON.parse(first.text);
			if (part.items) paths.push(...part.items.map((i) => i.path));
			if (part.text) {
				expect(part.text.isWellFormed()).toBe(true);
				text += part.text;
			}
			next = part.next;
		}
		return { paths, text };
	};
	expect((await pages("list_dir", { path: "sections" }, 1800)).paths).toEqual(
		names,
	);
	expect((await pages("read_file", { path }, 2400)).text).toBe(source);
	expect(
		(await call("propose_edit", { blockId: first.id, after: "edit" })).isError,
	).toBe(true);
	expect(port.propose).not.toHaveBeenCalled();
});

test("tool declarations stay compact and stable", () => {
	const declarations = fixture().tools.map(
		({ name, parameters, description }) => ({ name, description, parameters }),
	);
	const length = systemPrompt.length + JSON.stringify(declarations).length;
	console.log(
		"prompt",
		systemPrompt.length,
		"tools",
		length - systemPrompt.length,
		"total",
		length,
	);
	expect(systemPrompt.length).toBeLessThanOrEqual(315);
	expect(length).toBeLessThanOrEqual(3200);
});

test("outline, search and diagnostics bound results and advance cursors", () => {
	const tree = outline(blocks, undefined, 0);
	expect(JSON.stringify(tree).length).toBeLessThanOrEqual(3600);
	expect(tree.next?.offset).toBe(tree.items.length);
	expect(tree.items[0]?.title).toBe("靠岸0");
	const hits = search(blocks, "靠岸", 0);
	expect(JSON.stringify(hits).length).toBeLessThanOrEqual(1800);
	expect(hits.items.length).toBeLessThanOrEqual(10);
	expect(hits.next?.offset).toBe(hits.items.length);
	const frame = diagnostics(
		{
			revision: 1,
			stage: "live",
			diagnostics: blocks.map(() => ({
				path,
				line: 2,
				severity: "error",
				raw: "sensitive",
				message: "警告".repeat(100),
			})),
		},
		0,
	);
	expect(JSON.stringify(frame)).not.toContain("sensitive");
	expect(JSON.stringify(frame).length).toBeLessThanOrEqual(1800);
	expect(frame).toMatchObject({ next: { offset: expect.any(Number) } });
	expect(diagnostics(null, 0)).toEqual({ pending: true });
});

test.each([
	'🌊"\\\n',
	"\\",
	"\t",
])("read_blocks advances with %j and never proposes unread text", (sample) => {
	const read = new ReadSet();
	const source = { ...first, text: sample.repeat(2500) };
	let text = "";
	let start = 0;
	do {
		const result = read.read([source], [source.id], start);
		expect(JSON.stringify(result).length).toBeLessThanOrEqual(2400);
		const part = result.items[0]?.text;
		expect(part?.isWellFormed()).toBe(true);
		expect(part?.length).toBeGreaterThan(0);
		text += part;
		if (!result.next) break;
		expect(() => read.target(source.id, undefined)).toThrow("整块未读完");
		start = result.next.start;
	} while (start < source.text.length);
	expect(text).toBe(source.text);
	expect(read.target(source.id, undefined)).toEqual({ block: source });
});

test("only unique, read excerpts can become proposals", async () => {
	const { port, call } = fixture();
	const edit = { blockId: first.id, quote: "靠岸", after: "近岸" };
	expect((await call("propose_edit", edit)).isError).toBe(true);
	await call("read_blocks", { ids: [first.id] });
	expect((await call("propose_edit", { ...edit, quote: "原文" })).isError).toBe(
		true,
	);
	expect((await call("propose_edit", { ...edit, after: "靠岸" })).isError).toBe(
		true,
	);
	const result = await call("propose_edit", edit);
	expect(result.content).toEqual([
		{ type: "text", text: JSON.stringify({ patchId: proposal }) },
	]);
	expect(port.propose).toHaveBeenCalledTimes(1);
});

test("tool failures tell the model which field or excerpt to correct", async () => {
	const { call, port } = fixture();
	const args = { blockId: first.id, after: "新" };
	const message = async (name: string, input: object) => {
		const result = await call(name, input);
		expect(result.isError).toBe(true);
		const part = result.content[0];
		if (part?.type !== "text") throw Error("missing hint");
		expect(part.text.length).toBeLessThanOrEqual(256);
		return part.text;
	};
	expect(await message("propose_edit", args)).toContain("先 read_blocks");
	expect(await message("read_blocks", { ids: [first.id, "bad"] })).toContain(
		"ids.1",
	);
	expect(
		await message("read_blocks", { ids: ["b_00000000000000000000000999"] }),
	).toContain("块不存在");
	expect(
		await message("read_blocks", { ids: [first.id], start: 500 }),
	).toContain("偏移无效");
	await call("read_blocks", { ids: [first.id] });
	expect(await message("propose_edit", { ...args, quote: "原文" })).toContain(
		"100 次",
	);
	expect(await message("propose_edit", { ...args, quote: "未出现" })).toContain(
		"找不到",
	);
	port.blocks = async () => [{ ...first, text: `${"水".repeat(3000)}尾` }];
	await call("read_blocks", { ids: [first.id] });
	expect(await message("propose_edit", { ...args, quote: "尾" })).toContain(
		"超出已读范围",
	);
	expect(await message("propose_edit", args)).toContain("整块未读完");
	port.blocks = async () => {
		throw Error("不可泄露");
	};
	expect(await message("outline", {})).toBe("工具内部错误，请稍后重试。");
});

test("heading pages include nested bodies in source order and grant only returned edits", () => {
	const root: SourceBlock = { ...first, kind: "heading", text: "标题" };
	const tree = [
		root,
		...blocks.slice(1, 30).map((b, i) => ({
			...b,
			parent: i > 1 ? blocks[2]?.id : root.id,
			kind: i === 1 ? ("heading" as const) : b.kind,
		})),
	];
	expect(outline(tree, undefined, 0).items[0]?.n).toBe(2);
	const read = new ReadSet();
	const ids = tree.map((b) => b.id);
	let page = read.read(tree, [root.id], 0);
	expect(() => read.target(ids.at(-1) ?? first.id, undefined)).toThrow("未读");
	const seen = new Map();
	for (;;) {
		expect(JSON.stringify(page).length).toBeLessThanOrEqual(2400);
		for (const item of page.items)
			seen.set(item.id, (seen.get(item.id) ?? "") + item.text);
		if (!page.next) break;
		const { ids, start, offset } = page.next;
		page = read.read(tree, ids, start, offset);
	}
	expect([...seen.keys()]).toEqual(ids);
	for (const b of tree) {
		expect(seen.get(b.id)).toBe(b.text);
		expect(read.target(b.id, undefined).block).toEqual(b);
	}
});
test("Chinese reads are opt-in, paginated, and never count as English evidence", () => {
	const block = {
		...first,
		paired: { id: first.id, text: "中文译文".repeat(900) },
	};
	const read = new ReadSet();
	expect(JSON.stringify(read.read([block], [first.id], 0))).not.toContain(
		"中文译文",
	);
	const result = read.read([block], [first.id], 0, 0, () => true, true);
	expect(JSON.stringify(result)).toContain("中文译文");
	expect(JSON.stringify(result).length).toBeLessThanOrEqual(2400);
	expect(result.next).toMatchObject({ zh: true, offset: 1 });
	expect(() => read.target(first.id, "中文译文")).toThrow();
	expect(JSON.stringify(outline([block], undefined, 0))).not.toContain(
		"中文译文",
	);
	expect(JSON.stringify(outline([block], undefined, 0, () => true))).toContain(
		"中文译文",
	);
});
