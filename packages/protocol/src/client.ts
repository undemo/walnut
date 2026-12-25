import { z } from "zod";
import { type FilePath, upload } from "./domain.ts";
import { incomplete } from "./history.ts";
import { snapshotPath } from "./location.ts";
import {
	errorCode,
	LeafError,
	type Method,
	methods,
	type Notice,
	notifications,
	type Params,
	type Payload,
	type Result,
} from "./methods.ts";

const envelope = z.object({ jsonrpc: z.literal("2.0") }).passthrough();
const reply = z.object({
	id: z.number(),
	result: z.unknown(),
	error: z
		.object({
			message: z.string(),
			data: z.object({ code: errorCode, recovery: incomplete.optional() }),
		})
		.optional(),
});
const notice = z.object({
	method: z.enum(notificationsKeys()),
	params: z.unknown(),
});
function notificationsKeys() {
	return Object.keys(notifications) as Notice[];
}
/** Same-origin RPC and content-addressed images use the launch token. */
export class RpcClient {
	private sequence = 0;
	private pending = new Map<
		number,
		{ resolve: (v: unknown) => void; reject: (error: Error) => void }
	>();
	private listeners = new Map<Notice, Set<(v: unknown) => void>>();
	readonly socket: WebSocket;
	readonly address: URL;
	readonly ready: Promise<void>;
	constructor(address: URL) {
		this.address = address;
		const url = new URL("/rpc", address);
		url.protocol = address.protocol === "https:" ? "wss:" : "ws:";
		url.search = address.search;
		this.socket = new WebSocket(url);
		this.ready = new Promise((resolve, reject) => {
			this.socket.addEventListener("open", () => resolve(), { once: true });
			this.socket.addEventListener(
				"error",
				() => reject(new Error("连接失败")),
				{ once: true },
			);
		});
		this.socket.addEventListener("message", (e) =>
			this.receive(JSON.parse(e.data)),
		);
		this.socket.addEventListener("close", () => {
			for (const job of this.pending.values())
				job.reject(new Error("连接已关闭"));
			this.pending.clear();
		});
	}
	private receive(value: unknown) {
		const message = envelope.parse(value);
		if ("method" in message) {
			const event = notice.parse(message);
			for (const fn of this.listeners.get(event.method) ?? []) fn(event.params);
			return;
		}
		const { id, result, error } = reply.parse(message);
		const job = this.pending.get(id);
		this.pending.delete(id);
		if (error)
			job?.reject(
				new LeafError(error.data.code, error.message, error.data.recovery),
			);
		else job?.resolve(result);
	}
	async call<K extends Method>(
		method: K,
		params: Params<K>,
		signal?: AbortSignal,
	): Promise<Result<K>> {
		if (this.socket.readyState !== WebSocket.OPEN) await this.ready;
		signal?.throwIfAborted();
		const id = ++this.sequence;
		const abort = () => {
			this.pending.get(id)?.reject(new Error("请求已取消"));
			this.pending.delete(id);
		};
		try {
			const result = await new Promise<unknown>((resolve, reject) => {
				if (this.socket.readyState !== WebSocket.OPEN) {
					reject(new Error("连接已关闭"));
					return;
				}
				this.pending.set(id, { resolve, reject });
				signal?.addEventListener("abort", abort, { once: true });
				this.socket.send(
					JSON.stringify({ jsonrpc: "2.0", id, method, params }),
				);
			});
			return methods[method].result.parse(result) as Result<K>;
		} finally {
			signal?.removeEventListener("abort", abort);
			this.pending.delete(id);
		}
	}
	on<K extends Notice>(name: K, fn: (value: Payload<K>) => void) {
		const handlers = this.listeners.get(name) ?? new Set();
		this.listeners.set(name, handlers);
		const handler = (v: unknown) =>
			fn(notifications[name].parse(v) as Payload<K>);
		handlers.add(handler);
		return () => {
			handlers.delete(handler);
		};
	}
	translated = false;
	async docx(signal?: AbortSignal) {
		const url = new URL("/docx", this.address);
		url.search = this.address.search;
		if (this.translated) url.searchParams.set("translated", "1");
		const response = await fetch(url, { signal: signal ?? null });
		if (!response.ok) {
			if (
				[409, 500, 504].includes(response.status) &&
				response.headers.get("Content-Type")?.startsWith("text/plain")
			)
				throw new Error(await response.text());
			throw new Error("Word 导出失败，请重试");
		}
		return response.blob();
	}
	/** Download the vector document only if its revision still matches the preview. */
	async pdf(revision: number, signal?: AbortSignal) {
		const url = new URL("/pdf", this.address);
		url.search = this.address.search;
		if (this.translated) url.searchParams.set("translated", "1");
		url.searchParams.set("revision", String(revision));
		const response = await fetch(url, { signal: signal ?? null });
		if (response.status === 409)
			throw new Error("预览已更新，请等编译完成后再下载");
		if (!response.ok) throw new Error("PDF 下载失败，请重试");
		return response.blob();
	}
	fileUrl(path: FilePath, preview = false) {
		const url = new URL("/file", this.address);
		url.search = this.address.search;
		url.searchParams.set("path", path);
		if (preview) url.searchParams.set("preview", "1");
		return url.href;
	}
	upload(
		file: File,
		dir: string | undefined,
		progress: (loaded: number | null) => void,
	) {
		const url = new URL("/assets", this.address);
		url.search = this.address.search;
		url.searchParams.set("name", file.name);
		if (dir !== undefined) url.searchParams.set("dir", dir);
		return new Promise<z.output<typeof upload>>((resolve, reject) => {
			const req = new XMLHttpRequest();
			req.open("POST", url);
			req.setRequestHeader("Content-Type", "application/octet-stream");
			req.responseType = "json";
			req.upload.onprogress = (e) => progress(e.loaded);
			req.upload.onload = () => progress(null);
			req.onerror = () => reject(Error("上传连接失败"));
			req.onload = () => {
				const result = upload.safeParse(req.response);
				if (req.status === 201 && result.success) return resolve(result.data);
				const error = z
					.object({
						code: errorCode,
						message: z.string(),
						recovery: incomplete.optional(),
					})
					.safeParse(req.response);
				reject(
					error.success
						? new LeafError(
								error.data.code,
								error.data.message,
								error.data.recovery,
							)
						: Error("上传失败"),
				);
			};
			req.send(file);
		});
	}
	snapshotUrl(path: string) {
		const url = new URL(snapshotPath.parse(path), this.address);
		url.search = this.address.search;
		if (this.translated) url.searchParams.set("translated", "1");
		return url.href;
	}
	pageUrl(hash: string, scale = 1) {
		const url = new URL(`/pages/${hash}.png`, this.address);
		url.search = this.address.search;
		if (this.translated) url.searchParams.set("translated", "1");
		url.searchParams.set("scale", String(scale));
		return url.href;
	}
}
