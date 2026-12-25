import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { lstatSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { environmentModels, fileCredentials } from "@leaf/agent";
import {
	defineHandlers,
	filePath,
	LeafError,
	type Notice,
	type Payload,
	projectId,
} from "@leaf/protocol";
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
import { AccountsService } from "./services/accounts.ts";
import { AgentService, type Catalog } from "./services/agent.ts";
import { AssetService } from "./services/assets.ts";
import { BilingualService } from "./services/bilingual/service.ts";
import { nativeEngines } from "./services/engines.ts";
import { FileService } from "./services/files.ts";
import { HistoryService } from "./services/history.ts";
import { Library } from "./services/library.ts";
import { type Eviction, ProjectPool } from "./services/pool.ts";
import { PreviewService } from "./services/preview.ts";
import { SyncService } from "./services/sync.ts";
import { TexService } from "./services/tex/service.ts";
import { TexStore } from "./services/tex/store.ts";
import { Translated } from "./services/translated.ts";
import { removeProject } from "./services/trash.ts";
import { cleanWordTemps } from "./services/word.ts";
import { type Access, allowed, httpHandler } from "./transport/http.ts";
import { dispatcher } from "./transport/rpc.ts";
import { sourcePath } from "./workspace/files.ts";
import { pathKey, projectRoot, windows } from "./workspace/paths.ts";
import { Workspace } from "./workspace/workspace.ts";

/** Launch an editor for a paper root or a library of independent paper directories. */
export async function serve(
	target: string | { root: string; trash: (path: string) => Promise<void> },
	port = 0,
	host = "127.0.0.1",
	previewDelay?: number,
	idleDelay?: number,
	models?: Catalog,
	eviction?: Eviction,
	texStore?: TexStore,
) {
	const root = projectRoot(typeof target === "string" ? target : target.root);
	const remove = typeof target === "string" ? removeProject : target.trash;
	const log = pino();
	await cleanWordTemps().catch((err) => log.warn({ err }, "word.cleanup"));

	const entries = new ProjectPool<ReturnType<typeof openProject>>(eviction);
	const counters = new Map<string, { requests: number }>();
	const main = lstatSync(join(root, "main.tex"), { throwIfNoEntry: false });
	if (
		windows &&
		main &&
		!main.isDirectory() &&
		!readdirSync(root).includes("main.tex")
	)
		throw new LeafError("file_unavailable", "请将项目主文件改名为 main.tex");
	const single = main && !main.isDirectory();
	const config = single
		? join(homedir(), ".config", "walnut")
		: join(root, ".walnut");
	const credentials = fileCredentials(join(config, "credentials.json"));
	const catalog = models ?? (await environmentModels(credentials));
	const accounts = new AccountsService(
		catalog,
		credentials,
		join(config, "translator.json"),
	);
	const store = texStore ?? (await TexStore.open());
	const tex: TexService = new TexService(
		store,
		() => library?.projects() ?? [{ path: root, name: basename(root) }],
		log,
	);
	const options = { previewDelay, idleDelay, models: catalog, accounts, tex };
	const library: Library | undefined = single
		? undefined
		: new Library(
				root,
				(path) => {
					const current = entries.get(path);
					current?.workspace.scan("poll");
					return current?.preview;
				},
				async (from, to, move) => {
					await entries.retire(from);
					if (entries.get(from))
						throw new LeafError(
							"version_conflict",
							"项目正在使用，请关闭编辑页并等后台任务完成后重试",
						);
					await move();
					const counter = counters.get(pathKey(from));
					if (counter && to) counters.set(pathKey(to), counter);
					counters.delete(pathKey(from));
				},
				catalog,
				tex,
				remove,
			);
	if (!library)
		await entries.acquire(root, () => openProject(root, log, options));
	else entries.start((err) => log.error({ err }, "project.eviction"));
	async function project(url: URL) {
		const query = url.searchParams.get("project");
		if (!library) return query === null ? entries.get(root) : undefined;
		const id = projectId.safeParse(query);
		if (!id.success) return;
		const path = library.path(id.data);
		return entries.acquire(path, () => {
			library.path(id.data);
			const counter = counters.get(pathKey(path)) ?? { requests: 0 };
			counters.set(pathKey(path), counter);
			return openProject(
				path,
				log.child({ project: id.data }),
				options,
				counter,
			);
		});
	}
	// 固定令牌让链接和浏览器缓存在重启后仍然有效；不设则每次启动随机生成。
	const fixed = process.env.LEAF_TOKEN;
	if (fixed !== undefined && !/^[0-9a-f]{64}$/.test(fixed))
		throw new Error("LEAF_TOKEN 须为 64 位十六进制");
	const access = {
		token: fixed ?? randomBytes(32).toString("hex"),
		origin: "",
	};
	const requests = new Set<Promise<unknown>>();
	function track<T>(task: Promise<T>) {
		if (!windows) return task;
		requests.add(task);
		return task.finally(() => requests.delete(task));
	}
	let stopped: Promise<void> | undefined;
	let closing: Promise<void> | undefined;
	const handle = httpHandler(access, log, project, accounts, tex, library);
	const server = createServer((req, res) => {
		if (stopped) return res.writeHead(503).end();
		return track(handle(req, res));
	});
	attachRpc(server, access, project, log, track, () => !!stopped);
	server.listen(port, host);
	await once(server, "listening");
	const address = server.address();
	if (!address || typeof address === "string")
		throw new Error("TCP 地址不可用");
	// 反向代理部署时用公开地址（如 https://walnut.example.com）做同源校验。
	access.origin = process.env.LEAF_ORIGIN ?? `http://127.0.0.1:${address.port}`;
	const url = new URL(`/?token=${access.token}`, access.origin);
	if (library) url.searchParams.set("library", "1");
	async function close() {
		tex.close();
		if (!windows) {
			server.close();
			await Promise.all([library?.close(), entries.close()]);
			return;
		}
		stopped ??= new Promise<void>((resolve) => server.close(() => resolve()));
		await Promise.allSettled(requests);
		await Promise.all([library?.close(), entries.close(), stopped]);
	}
	return {
		url,
		revealPath(id: string | null, file?: string) {
			const dir = library ? library.path(projectId.parse(id)) : root;
			return file === undefined ? dir : sourcePath(dir, filePath.parse(file));
		},
		close: () => {
			if (!closing)
				closing = close().catch((error) => {
					closing = undefined;
					throw error;
				});
			return closing;
		},
	};
}

function openProject(
	root: string,
	log: Logger,
	options: ProjectOptions,
	counter = { requests: 0 },
) {
	const workspace = new Workspace(root);
	const ws = new WebSocketServer({
		noServer: true,
		maxPayload: 4 * 1024 * 1024,
	});
	void workspace.blocks;
	const services = attachWorkspace(workspace, ws, log, options, counter);
	const { preview, history, agent, bilingual, resources } = services;
	let pending = 0;
	return {
		lastUse: performance.now(),
		hold() {
			pending++;
			return () => {
				pending--;
				this.lastUse = performance.now();
			};
		},
		get busy() {
			return (
				pending > 0 ||
				[...ws.clients].some(
					(client) => client.readyState === WebSocket.OPEN,
				) ||
				preview.busy ||
				services.translation?.preview.busy ||
				agent.busy ||
				bilingual.busy
			);
		},
		workspace,
		preview,
		ws,
		get translated() {
			return services.translation?.preview;
		},
		assets: new AssetService(workspace),
		connect: connection(workspace, services, log),
		close: async (idle = false) => {
			if (idle) {
				workspace.flush();
				await history.checkpoint();
				log.info("project.evicted");
			}
			for (const client of ws.clients) client.terminate();
			ws.close();
			await Promise.all([preview.save(), services.translation?.close()]);
			resources.close();
			bilingual.close();
			await agent.close();
			await history.close();
			await workspace.close();
			await preview.close();
		},
	};
}

function connection(
	workspace: Workspace,
	services: ReturnType<typeof attachWorkspace>,
	log: Logger,
) {
	const { preview, history, agent, bilingual, resources } = services;
	const files = new FileService(workspace, history, bilingual);
	return (client: WebSocket) => {
		const key = Symbol();
		let current = preview;
		const sync = new SyncService(workspace, preview, log);
		const select = (translated: boolean) => {
			current.setScale(key, undefined);
			current = translated ? services.translate().preview : preview;
			sync.preview = current;
			return current;
		};
		client.once("close", () => {
			current.setScale(key, undefined);
			if (![...services.clients].some((c) => c.readyState === WebSocket.OPEN)) {
				bilingual.pause();
				void preview.save();
				void services.translation?.preview.save();
			}
		});
		return dispatcher(
			defineHandlers({
				...projectHandlers(workspace, history, bilingual),
				...agentHandlers(agent, workspace, () => current),
				...historyHandlers(history),
				...docHandlers(workspace, bilingual),
				...bilingualHandlers(bilingual),
				...syncHandlers(sync, workspace),
				...fsHandlers(workspace, files),
				...previewHandlers(() => current, select, key),
				"tex.current": () => resources.current,
				"tex.decide": async (decision) => {
					return { applied: !!(await resources.decide(decision)) };
				},
			}),
			log,
		);
	};
}
interface ProjectOptions {
	tex: TexService;
	previewDelay: number | undefined;
	idleDelay: number | undefined;
	models: Catalog;
	accounts: AccountsService;
}
function attachWorkspace(
	workspace: Workspace,
	ws: WebSocketServer,
	log: Logger,
	options: ProjectOptions,
	counter: { requests: number },
) {
	const { previewDelay, idleDelay, models } = options;
	const broadcast = broadcaster(ws);
	let translation: Translated | undefined;
	const resources = options.tex.open(
		workspace.root,
		(state) => broadcast("tex.changed", state),
		() => {
			preview.recompile();
			translation?.preview.recompile();
		},
	);
	const preview = new PreviewService(
		workspace,
		nativeEngines(() => resources.fonts),
		log,
		(v) => broadcast("preview.frame", v),
		previewDelay,
		resources.source,
		workspace.root,
		(revision) => broadcast("preview.started", { translated: false, revision }),
	);
	wireWorkspace(workspace, broadcast, log);
	const changed = (v: Payload<"history.changed">) =>
		broadcast("history.changed", v);
	const history = new HistoryService(workspace, changed, idleDelay, log, true);
	const agent = new AgentService(
		workspace,
		preview,
		history,
		broadcast,
		models,
		options.accounts,
	);
	const bilingual = new BilingualService({
		counter,
		ws: workspace,
		agent,
		history,
		broadcast,
		log,
	});
	return {
		preview,
		history,
		agent,
		bilingual,
		resources,
		clients: ws.clients,
		get translation() {
			return translation;
		},
		translate() {
			translation ??= new Translated(
				workspace,
				resources,
				log,
				(v) => broadcast("preview.translation", v),
				(revision) =>
					broadcast("preview.started", { translated: true, revision }),
			);
			return translation;
		},
	};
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
	access: Access,
	project: (url: URL) => Promise<ReturnType<typeof openProject> | undefined>,
	log: Logger,
	track: <T>(task: Promise<T>) => Promise<T>,
	stopping: () => boolean,
) {
	server.on("upgrade", async (req, socket, head) => {
		if (stopping()) return socket.destroy();
		const url = URL.parse(req.url ?? "/", access.origin);
		let current: ReturnType<typeof openProject> | undefined;
		try {
			if (url?.pathname === "/rpc" && allowed(req, url, access))
				current = await track(project(url));
		} catch (err) {
			log.warn({ err }, "Project unavailable");
		}
		if (!current) {
			socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
			return;
		}
		if (socket.destroyed || stopping()) return socket.destroy();
		const instance = current;
		const { ws, connect } = instance;
		ws.handleUpgrade(req, socket, head, (client) => {
			const dispatch = connect(client);
			client.once("close", () => {
				instance.lastUse = performance.now();
			});
			client.on("error", (err) => log.warn({ err }, "WebSocket"));
			client.on("message", async (message) => {
				if (stopping()) return;
				const reply = await track(
					dispatch(message.toString()).finally(instance.hold()),
				);
				if (client.readyState === WebSocket.OPEN)
					client.send(JSON.stringify(reply));
			});
		});
	});
}
