import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { NativeFullBuild } from "@leaf/native";
import { defineHandlers, type Notice, type Payload } from "@leaf/protocol";
import { type Logger, pino } from "pino";
import { WebSocket, WebSocketServer } from "ws";
import { docHandlers } from "./handlers/doc.ts";
import { fsHandlers } from "./handlers/fs.ts";
import { previewHandlers } from "./handlers/preview.ts";
import { projectHandlers } from "./handlers/project.ts";
import { PreviewService } from "./services/preview.ts";
import { type Access, allowed, httpHandler } from "./transport/http.ts";
import { dispatcher } from "./transport/rpc.ts";
import { Workspace } from "./workspace/workspace.ts";

/** Serve a single project until the caller closes its listening socket. */
export async function serve(root: string, port = 0, host = "127.0.0.1") {
	const log = pino(),
		workspace = new Workspace(root),
		ws = new WebSocketServer({ noServer: true, maxPayload: 4 * 1024 * 1024 });
	const preview = attachWorkspace(workspace, ws, log);
	const dispatch = dispatcher(
		defineHandlers({
			...projectHandlers(workspace),
			...docHandlers(workspace),
			...fsHandlers(workspace),
			...previewHandlers(preview),
		}),
		log,
	);
	const access = { token: randomBytes(32).toString("hex"), origin: "" };
	const server = createServer(httpHandler(access, preview, log));
	attachRpc(server, ws, access, dispatch, log);
	server.listen(port, host);
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string")
		throw new Error("TCP 地址不可用");
	access.origin = `http://127.0.0.1:${address.port}`;
	return {
		url: new URL(`/?token=${access.token}`, access.origin),
		close: () => {
			for (const client of ws.clients) client.terminate();
			ws.close();
			workspace.close();
			preview.close();
			server.close();
		},
	};
}

function attachWorkspace(
	workspace: Workspace,
	ws: WebSocketServer,
	log: Logger,
) {
	const broadcast = <K extends Notice>(method: K, params: Payload<K>) => {
		const msg = JSON.stringify({ jsonrpc: "2.0", method, params });
		for (const client of ws.clients)
			if (client.readyState === WebSocket.OPEN) client.send(msg);
	};
	const preview = new PreviewService(
		workspace,
		new NativeFullBuild(workspace.root),
		log,
		(value) => broadcast("preview.frame", value),
	);
	workspace.on("change", (v) => {
		log.info(
			{
				traceId: randomUUID(),
				path: v.path,
				origin: v.origin,
				version: v.version,
			},
			"doc.updates",
		);
		broadcast("doc.updates", v);
	});
	workspace.on("files", (v, source) => {
		log.info({ source, ...v }, "fs.changed");
		broadcast("fs.changed", v);
	});
	workspace.on("fault", (err) =>
		log.error({ traceId: randomUUID(), err }, "workspace"),
	);

	return preview;
}
function attachRpc(
	server: Server,
	ws: WebSocketServer,
	access: Access,
	dispatch: ReturnType<typeof dispatcher>,
	log: Logger,
) {
	server.on("upgrade", (req, socket, head) => {
		const url = URL.parse(req.url ?? "/", access.origin);
		if (!url || url.pathname !== "/rpc" || !allowed(req, url, access)) {
			socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
			return;
		}
		ws.handleUpgrade(req, socket, head, (client) => {
			client.on("error", (err) => log.warn({ err }, "WebSocket"));
			client.on("message", async (message) => {
				const reply = await dispatch(message.toString());
				if (client.readyState === WebSocket.OPEN)
					client.send(JSON.stringify(reply));
			});
		});
	});
}
