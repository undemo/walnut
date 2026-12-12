import { marked } from "marked";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { referenceBlock } from "./agent-links.tsx";
import { Markdown } from "./markdown.tsx";

const render = (source: string) =>
	renderToStaticMarkup(<Markdown source={source} />);

test("Markdown references use the last complete valid block ID", () => {
	const id = "b_01M9N9SGFYE2FG35APQQCSZ0J1";
	const source = `[横向布点](leaf:b_01M9N9SGFYE2FG35APQQCSZ0J1/block/b_01M9N9SGFYE2FG35APQQCSZ0J1)
([block](leaf:b_…/block/b_…))
([block](leaf:b_00000000000000000000000000/block/b_01M9N9SGFYE2FG35APQQCSZ0J1))
[横向布点](${id})
[旧版](leaf:block/${id})
[尾部无效](leaf:${id}/block/b_80000000000000000000000000)
[过长](${id}0)`;
	const ids: (string | undefined)[] = [];
	marked.walkTokens(marked.lexer(source), (token) => {
		if (token.type === "link") ids.push(referenceBlock(token.href));
	});
	expect(ids).toEqual([id, undefined, id, id, id, id, undefined]);
});

test("assistant HTML and unsafe links never create active elements", () => {
	const html = render(
		"<script>alert(1)</script>\n\n<img src=x onerror=alert(1)>\n\n[危险](javascript:alert(1)) [地址](data:text/plain,attack) [本地](//host) ![图](https://host/i)",
	);
	expect(html).not.toMatch(/<(?:script|img|a)\b| href=/i);
	expect(html).toContain("&lt;script&gt;");
	expect(render("[外部](https://example.org)")).toContain(
		'href="https://example.org" target="_blank" rel="noopener noreferrer"',
	);
	expect(render("[失效](leaf:block/missing)")).toContain(
		"引用目标不存在或已失效",
	);
});
test("Markdown blocks and partial streamed code are readable", () => {
	const html = render(
		"**粗体** *斜体* `x`\n\n1. 一\n\n- 二\n\n> 引文\n\n| a | b |\n|---|---|\n|a|b|\n\n```tex\n<unfinished>",
	);
	for (const tag of [
		"strong",
		"em",
		"code",
		"ol",
		"ul",
		"blockquote",
		"table",
		"pre",
	])
		expect(html).toContain(`<${tag}`);
	expect(html).toContain("&lt;unfinished&gt;");
});
