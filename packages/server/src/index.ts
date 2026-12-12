import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { defineHandlers, type Notice, type Payload } from "@leaf/protocol";
import { type Logger, pino } from "pino";
import { WebSocket, WebSocketServer } from "ws";
import { docHandlers } from "./handlers/doc.ts";
import { fsHandlers } from "./handlers/fs.ts";
import { historyHandlers } from "./handlers/history.ts";
import { previewHandlers } from "./handlers/preview.ts";
import { projectHandlers } from "./handlers/project.ts";
import { syncHandlers } from "./handlers/sync.ts";
import { nativeEngines } from "./services/engines.ts";
import { HistoryService } from "./services/history.ts";
import { PreviewService } from "./services/preview.ts";
import { SyncService } from "./services/sync.ts";
import { type Access, allowed, httpHandler } from "./transport/http.ts";
import { dispatcher } from "./transport/rpc.ts";
import { Workspace } from "./workspace/workspace.ts";

/** Serve a single project until the caller closes its listening socket. */
export async function serve(
	root: string,
	port = 0,
	host = "127.0.0.1",
	previewDelay?: number,
	idleDelay?: number,
) {
	const log = pino(),
		workspace = new Workspace(root),
		ws = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
	void workspace.blocks;
	const { preview, history } = attachWorkspace(workspace, ws, log, {
		previewDelay,
		idleDelay,
	});
	const access = { token: randomBytes(32).toString("hex"), origin: "" };
	const server = createServer(httpHandler(access, preview, log));
	const connect = connection(workspace, preview, history, log);
	attachRpc(server, ws, access, connect, log);
	server.listen(port, host);
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string")
		throw new Error("TCP 地址不可用");
	access.origin = `http://127.0.0.1:${address.port}`;
	return {
		url: new URL(`/?token=${access.token}`, access.origin),
		close: async () => {
			for (const client of ws.clients) client.terminate();
			ws.close();
			await history.close();
			await workspace.close();
			server.close();
			await preview.close();
		},
	};
}

function connection(
	workspace: Workspace,
	preview: PreviewService,
	history: HistoryService,
	log: Logger,
) {
	const sync = new SyncService(workspace, preview, log);
	return (client: WebSocket) => {
		const key = Symbol();
		client.once("close", () => preview.setScale(key, undefined));
		return dispatcher(
			defineHandlers({
				...projectHandlers(workspace, history),
				...historyHandlers(history),
				...docHandlers(workspace),
				...syncHandlers(sync, workspace),
				...fsHandlers(workspace),
				...previewHandlers(preview, key),
			}),
			log,
		);
	};
}
function attachWorkspace(
	workspace: Workspace,
	ws: WebSocketServer,
	log: Logger,
	delays: { previewDelay: number | undefined; idleDelay: number | undefined },
) {
	const broadcast = <K extends Notice>(method: K, params: Payload<K>) => {
		const msg = JSON.stringify({ jsonrpc: "2.0", method, params });
		for (const client of ws.clients)
			if (client.readyState === WebSocket.OPEN) client.send(msg);
	};
	const preview = new PreviewService(
		workspace,
		nativeEngines,
		log,
		(value) => broadcast("preview.frame", value),
		delays.previewDelay,
	);
	workspace.on("change", (v) => {
		const { path, origin, version } = v;
		log.info({ traceId: randomUUID(), path, origin, version }, "doc.updates");
		broadcast("doc.updates", v);
	});
	workspace.on("files", (v, source) => {
		log.info({ source, ...v }, "fs.changed");
		broadcast("fs.changed", v);
	});
	workspace.on("fault", (err) =>
		log.error({ traceId: randomUUID(), err }, "workspace"),
	);

	const changed = (value: Payload<"history.changed">) =>
		broadcast("history.changed", value);
	const history = new HistoryService(workspace, changed, delays.idleDelay, log);
	return { preview, history };
}
function attachRpc(
	server: Server,
	ws: WebSocketServer,
	access: Access,
	connect: (client: WebSocket) => ReturnType<typeof dispatcher>,
	log: Logger,
) {
	server.on("upgrade", (req, socket, head) => {
		const url = URL.parse(req.url ?? "/", access.origin);
		if (!url || url.pathname !== "/rpc" || !allowed(req, url, access)) {
			socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
			return;
		}
		ws.handleUpgrade(req, socket, head, (client) => {
			const dispatch = connect(client);
			client.on("error", (err) => log.warn({ err }, "WebSocket"));
			client.on("message", async (message) => {
				const reply = await dispatch(message.toString());
				if (client.readyState === WebSocket.OPEN)
					client.send(JSON.stringify(reply));
			});
		});
	});
}
