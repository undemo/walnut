import type { IncomingMessage, ServerResponse } from "node:http";
import { accounts } from "@leaf/agent";
import { loginAnswer, translatorChoice } from "@leaf/protocol";
import type { AccountsService } from "../services/accounts.ts";
import { body, json, reply } from "./reply.ts";

export async function accountRequest(
	req: IncomingMessage,
	res: ServerResponse,
	url: URL,
	service: AccountsService,
) {
	res.setHeader("Cache-Control", "no-store");
	try {
		if (req.method === "GET" && url.pathname === "/accounts")
			return json(res, 200, { accounts: await service.list() });
		if (url.pathname === "/accounts/translator") {
			if (req.method === "GET")
				return json(res, 200, await service.translator());
			if (req.method === "POST")
				return json(
					res,
					200,
					await service.translator(translatorChoice.parse(await body(req))),
				);
		}
		const match = /^\/accounts\/([^/]+)(?:\/(login|answer))?$/.exec(
			url.pathname,
		);
		const account = accounts.find((a) => a.provider === match?.[1]);
		if (!match || !account) return reply(res, 404, "账号不存在");
		const { provider } = account;
		if (req.method === "GET" && match[2] === "login") {
			const controller = new AbortController();
			res.once("close", () => controller.abort());
			res.writeHead(200, { "Content-Type": "text/event-stream" });
			await service.login(account, controller, (step) =>
				res.write(`data: ${JSON.stringify(step)}\n\n`),
			);
			res.end();
			return;
		}
		if (req.method === "POST" && match[2] === "answer")
			service.answer(provider, loginAnswer.parse(await body(req)).text);
		else if (req.method === "DELETE" && !match[2])
			await service.logout(provider);
		else return reply(res, 405, "请求方式无效");
		return json(res, 200, {});
	} catch (error) {
		return reply(
			res,
			400,
			error instanceof Error ? error.message : String(error),
		);
	}
}
