import { type MarkedToken, marked, type Token, type Tokens } from "marked";
import { Fragment, memo, type ReactNode, useDeferredValue } from "react";
import { Reference } from "./agent-links.tsx";
import "./markdown.css";

function row(cells: Tokens.TableCell[], Cell: "th" | "td") {
	return (
		<tr>
			{cells.map((c, i) => (
				<Cell key={`${c.text}-${i}`}>{render(c.tokens)}</Cell>
			))}
		</tr>
	);
}

function block(t: MarkedToken): ReactNode {
	switch (t.type) {
		case "blockquote":
			return <blockquote>{render(t.tokens)}</blockquote>;
		case "paragraph":
			return <p>{render(t.tokens)}</p>;
		case "heading":
			return <h4>{render(t.tokens)}</h4>;
		case "list": {
			const List = t.ordered ? "ol" : "ul";
			return <List start={t.start || undefined}>{render(t.items)}</List>;
		}
		case "list_item":
			return <li>{render(t.tokens)}</li>;
		case "table":
			return (
				<div className="table-scroll">
					<table>
						<thead>{row(t.header, "th")}</thead>
						<tbody>
							{t.rows.map((r, i) => (
								<Fragment key={`${r[0]?.text}-${i}`}>{row(r, "td")}</Fragment>
							))}
						</tbody>
					</table>
				</div>
			);
		case "code":
			return (
				<pre>
					<code>{t.text}</code>
				</pre>
			);
		case "hr":
			return <hr />;
		default:
			return inline(t);
	}
}

function inline(t: MarkedToken): ReactNode {
	switch (t.type) {
		case "strong":
			return <strong>{render(t.tokens)}</strong>;
		case "em":
			return <em>{render(t.tokens)}</em>;
		case "del":
			return <del>{render(t.tokens)}</del>;
		case "br":
			return <br />;
		case "link":
			return <Reference href={t.href}>{t.text}</Reference>;
		case "codespan":
			return (
				<Reference href={t.text} code>
					<code>{t.text}</code>
				</Reference>
			);
		case "text":
			return t.tokens ? render(t.tokens) : t.text;
		case "escape":
		case "html":
		case "image":
			return t.text;
		default:
			return null;
	}
}

/** Only built-in marked tokens are enabled. React escapes every text node, including raw HTML. */
function render(tokens: Token[]): ReactNode {
	return tokens.map((token, i) => (
		<Fragment key={`${i}-${token.type}`}>
			{block(token as MarkedToken)}
		</Fragment>
	));
}
const Content = memo(function Content({ source }: { source: string }) {
	try {
		return render(marked.lexer(source));
	} catch {
		return source;
	}
});
export function Markdown({ source }: { source: string }) {
	const text = useDeferredValue(source);
	return (
		<div className="answer">
			<Content source={text} />
		</div>
	);
}
