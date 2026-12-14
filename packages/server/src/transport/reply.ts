import type { ServerResponse } from "node:http";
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
