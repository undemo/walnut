import type { IncomingMessage, ServerResponse } from "node:http";
import { LeafError } from "@leaf/protocol";
export async function body(req: IncomingMessage): Promise<unknown> {
	if (req.headers["content-type"] !== "application/json")
		throw new LeafError("invalid_params", "请提交 JSON");
	let text = "";
	req.setEncoding("utf8");
	for await (const chunk of req.iterator({ destroyOnReturn: false })) {
		text += chunk;
		if (text.length > 2048) throw new LeafError("invalid_params", "请求过长");
	}
	return JSON.parse(text);
}

export function reply(
	res: ServerResponse,
	code: number,
	body: string | Buffer,
	type = "text/plain; charset=utf-8",
) {
	res.writeHead(code, {
		"Content-Type": type,
		"X-Content-Type-Options": "nosniff",
		"Referrer-Policy": "no-referrer",
	});
	res.end(body);
}

export function json(res: ServerResponse, status: number, value: unknown) {
	reply(res, status, JSON.stringify(value), "application/json; charset=utf-8");
}
