import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { defineHandlers, type Notice, type Payload } from "@leaf/protocol";
import { type Logger, pino } from "pino";
import { WebSocket, WebSocketServer } from "ws";
import { agentHandlers } from "./handlers/agent.ts";
import { bilingualHandlers } from "./handlers/bilingual.ts";
import { docHandlers } from "./handlers/doc.ts";
import { fsHandlers } from "./handlers/fs.ts";
import { historyHandlers } from "./handlers/history.ts";
import { previewHandlers } from "./handlers/preview.ts";
import { projectHandlers } from "./handlers/project.ts";
import { syncHandlers } from "./handlers/sync.ts";
import { AgentService, type Catalog } from "./services/agent.ts";
import { BilingualService } from "./services/bilingual/service.ts";
import { nativeEngines } from "./services/engines.ts";
import { FileService } from "./services/files.ts";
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
	models?: Catalog,
) {
	const log = pino(),
		workspace = new Workspace(root),
		ws = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
	void workspace.blocks;
	const options = { previewDelay, idleDelay, models };
	const services = attachWorkspace(workspace, ws, log, options);
	const { preview, history, agent, bilingual } = services;
	const access = { token: randomBytes(32).toString("hex"), origin: "" };
	const server = createServer(httpHandler(access, preview, log, workspace));
	const connect = connection(workspace, services, log);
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
			bilingual.close();
			await agent.close();
			await history.close();
			await workspace.close();
			server.close();
			await preview.close();
		},
	};
}

function connection(
	workspace: Workspace,
	{ preview, history, agent, bilingual }: ReturnType<typeof attachWorkspace>,
	log: Logger,
) {
	const sync = new SyncService(workspace, preview, log);
	const files = new FileService(workspace, history, bilingual);
	return (client: WebSocket) => {
		const key = Symbol();
		client.once("close", () => preview.setScale(key, undefined));
		return dispatcher(
			defineHandlers({
				...projectHandlers(workspace, history),
				...agentHandlers(agent, workspace),
				...historyHandlers(history),
				...docHandlers(workspace, bilingual),
				...bilingualHandlers(bilingual),
				...syncHandlers(sync, workspace),
				...fsHandlers(workspace, files),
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
	options: {
		previewDelay: number | undefined;
		idleDelay: number | undefined;
		models: Catalog | undefined;
	},
) {
	const { previewDelay, idleDelay, models } = options;
	const broadcast = broadcaster(ws);
	const preview = new PreviewService(
		workspace,
		nativeEngines,
		log,
		(v) => broadcast("preview.frame", v),
		previewDelay,
	);
	wireWorkspace(workspace, broadcast, log);
	const changed = (v: Payload<"history.changed">) =>
		broadcast("history.changed", v);
	const history = new HistoryService(workspace, changed, idleDelay, log);
	const agent = new AgentService(
		workspace,
		preview,
		history,
		broadcast,
		models,
	);
	const bilingual = new BilingualService({
		ws: workspace,
		agent,
		history,
		broadcast,
		log,
	});
	return { preview, history, agent, bilingual };
}
function broadcaster(ws: WebSocketServer) {
	return <K extends Notice>(method: K, params: Payload<K>) => {
		const msg = JSON.stringify({ jsonrpc: "2.0", method, params });
		for (const client of ws.clients)
			if (client.readyState === WebSocket.OPEN) client.send(msg);
	};
}
function wireWorkspace(
	workspace: Workspace,
	broadcast: ReturnType<typeof broadcaster>,
	log: Logger,
) {
	workspace.on("change", (v) => {
		const { path, origin, version } = v;
		log.info({ traceId: randomUUID(), path, origin, version }, "doc.updates");
		broadcast("doc.updates", v);
	});
	workspace.on("files", (v, source) => {
		log.info({ source, ...v }, "fs.changed");
		const visible = (p: string) => !p.startsWith(".");
		const added = v.added.filter(visible),
			removed = v.removed.filter(visible),
			modified = v.modified.filter(visible);
		const moved = v.moved?.filter((m) => visible(m.from));
		if (
			added.length ||
			removed.length ||
			modified.length ||
			!(v.added.length + v.removed.length + v.modified.length)
		)
			broadcast("fs.changed", {
				added,
				removed,
				modified,
				...(moved?.length ? { moved } : {}),
			});
	});
	workspace.on("fault", (err) =>
		log.error({ traceId: randomUUID(), err }, "workspace"),
	);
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
