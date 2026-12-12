import { randomUUID } from "node:crypto";
import {
	type defineHandlers,
	LeafError,
	type Method,
	methods,
} from "@leaf/protocol";
import type { Logger } from "pino";
import { ZodError, z } from "zod";

const request = z.object({
	jsonrpc: z.literal("2.0"),
	id: z.union([z.number().int(), z.string()]),
	method: z.string(),
	params: z.unknown(),
});
function failure(
	id: string | number | null,
	code: number,
	message: string,
	category: string,
	traceId?: string,
	recovery?: LeafError["recovery"],
) {
	return {
		jsonrpc: "2.0",
		id,
		error: { code, message, data: { code: category, traceId, recovery } },
	};
}
export function dispatcher(
	handle: ReturnType<typeof defineHandlers>,
	log: Logger,
) {
	return async (raw: string) => {
		let id: string | number | null = null;
		let value: unknown;
		try {
			value = JSON.parse(raw);
		} catch {
			return failure(null, -32700, "Invalid JSON", "invalid_params");
		}
		const parsed = request.safeParse(value);
		if (!parsed.success)
			return failure(null, -32600, "Invalid Request", "invalid_params");
		try {
			const req = parsed.data;
			id = req.id;
			if (!Object.hasOwn(methods, req.method))
				return failure(id, -32601, "未知方法", "method_not_found");
			return {
				jsonrpc: "2.0",
				id,
				result: await handle(req.method as Method, req.params),
			};
		} catch (err) {
			return failedRequest(id, err, log);
		}
	};
}

function failedRequest(id: string | number | null, err: unknown, log: Logger) {
	if (err instanceof ZodError)
		return failure(id, -32602, "参数无效", "invalid_params");
	if (err instanceof LeafError)
		return failure(id, -32000, err.message, err.code, undefined, err.recovery);
	const traceId = randomUUID();
	log.error({ traceId, err }, "RPC failed");
	return failure(
		id,
		-32603,
		`服务出错 (${traceId})`,
		"internal_error",
		traceId,
	);
}
