import { randomUUID } from "node:crypto";
import { constants, lstatSync } from "node:fs";
import {
	lstat,
	mkdir,
	open,
	readdir,
	realpath,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import type { Message } from "@earendil-works/pi-ai";
import {
	agentEvent,
	instructions,
	LeafError,
	modelConfig,
	modelThinkingLevel,
	patch,
	type Question,
	question,
	runId,
	type Session,
	session,
	sessionId,
} from "@leaf/protocol";
import { z } from "zod";
import { details } from "./events.ts";
import { questionImages } from "./history.ts";

const journalHeader = session.extend({
	instructions,
	thinking: modelThinkingLevel.default("off"),
});
type Header = z.infer<typeof journalHeader>;
const text = z.object({ type: z.literal("text"), text: z.string() });
const image = z.object({
	type: z.literal("image"),
	mimeType: z.string(),
	data: z.uuid(),
});
const content = z.array(z.union([text, image]));
const toolCall = z.object({
	type: z.literal("toolCall"),
	name: z.string(),
	id: z.string(),
	arguments: z.record(z.string(), z.json()),
});
const tokens = {
	input: z.number(),
	output: z.number(),
	cacheRead: z.number(),
	cacheWrite: z.number(),
};
const timestamp = z.number();
/** Keep image references, replayable messages and usage. Provider diagnostics can contain credentials. */
const message = z.discriminatedUnion("role", [
	z.object({
		role: z.literal("user"),
		timestamp,
		content: z.union([z.string(), content]),
	}),
	z.object({
		role: z.literal("assistant"),
		timestamp,
		api: z.string(),
		model: z.string(),
		provider: z.string(),
		content: z.array(z.union([text, toolCall])),
		stopReason: z.enum([
			"stop",
			"toolUse",
			"error",
			"aborted",
			"length",
			"pending",
			"deferred",
		]),
		usage: z.object({
			...tokens,
			totalTokens: z.number(),
			cost: z.object({ ...tokens, total: z.number() }),
		}),
	}),
	z.object({
		role: z.literal("toolResult"),
		timestamp,
		toolCallId: z.string(),
		toolName: z.string(),
		content,
		isError: z.boolean(),
		details: details.default({ summary: "调用失败", patchId: null }),
	}),
]);

function persisted(m: Message) {
	if (m.role === "assistant")
		return message.parse({
			...m,
			content: m.content.filter((p) => p.type !== "thinking"),
		});

	if (m.role === "toolResult" && m.isError) {
		const info = details.safeParse(m.details).data;
		const aborted = m.content.some(
			(p) => p.type === "text" && p.text === "Operation aborted",
		);
		return message.parse({
			...m,
			details: info,
			content: [
				{
					type: "text",
					text: aborted ? "用户已停止" : (info?.summary ?? "调用失败"),
				},
			],
		});
	}
	return message.parse(m);
}

const record = z.discriminatedUnion("type", [
	z.object({ type: z.literal("config"), ...modelConfig }),
	z.object({ type: z.literal("start"), runId, question }),
	z.object({ type: z.literal("message"), message }),
	z.object({ type: z.literal("finish"), events: z.array(agentEvent) }),
	z.object({ type: z.literal("patch"), patch }),
	z.object({
		type: z.literal("compact"),
		summary: z.string(),
		keep: z.int().nonnegative(),
	}),
]);
export type Entry = z.infer<typeof record>;

function failure(): never {
	throw new LeafError("session_io", "无法读写会话记录");
}

async function directory(root: string, create: boolean) {
	let path = root;
	for (const part of [".leaf", "sessions"]) {
		path = join(path, part);
		if (create) await mkdir(path, { recursive: true, mode: 0o700 });
		const info = lstatSync(path, { throwIfNoEntry: false });
		if (!info) return;
		if (!info.isDirectory()) failure();
	}
	if (create) {
		const ignore = join(path, ".gitignore");
		if (!lstatSync(ignore, { throwIfNoEntry: false }))
			await writeFile(ignore, "*\n", { flag: "wx" });
		if (!(await lstat(ignore)).isFile()) failure();
	}
	return path;
}

async function file(path: string, flags: number) {
	if ((await realpath(path)) !== path) failure();
	const stat = await lstat(path);
	if (!stat.isFile() || stat.nlink !== 1) failure();
	return open(path, flags | constants.O_NOFOLLOW);
}

/** One append queue per session, shared by model events and patch reviews. */
export class Journal {
	private tail = Promise.resolve();
	private readonly path: string;
	readonly session: Session;
	readonly instructions: string | undefined;
	private constructor(path: string, { instructions, ...header }: Header) {
		this.instructions = instructions;
		this.path = path;
		this.session = header;
	}
	static async create(root: string, header: Header) {
		try {
			const dir = await directory(root, true);
			if (!dir) return failure();
			const path = join(dir, `${sessionId.parse(header.id)}.jsonl`);
			await writeFile(
				path,
				`${JSON.stringify(journalHeader.parse(header))}\n`,
				{
					flag: "wx",
					mode: 0o600,
				},
			);
			return new Journal(path, header);
		} catch {
			return failure();
		}
	}
	static async load(root: string) {
		try {
			const dir = await directory(root, false);
			if (!dir) return [];
			const result = [];
			for (const name of await readdir(dir)) {
				if (!name.endsWith(".jsonl")) continue;
				const path = join(dir, name);
				const data = await file(path, constants.O_RDONLY);
				try {
					const [first, ...lines] = (await data.readFile("utf8"))
						.trimEnd()
						.split("\n");
					const header = journalHeader.parse(JSON.parse(first ?? ""));
					if (name !== `${header.id}.jsonl`) failure();
					result.push({
						journal: new Journal(path, header),
						entries: lines.map((line) => record.parse(JSON.parse(line))),
					});
				} finally {
					await data.close();
				}
			}
			return result;
		} catch {
			return failure();
		}
	}

	private imagePath(id: string) {
		return `${this.path}.${z.uuid().parse(id)}.img`;
	}
	async storeImage(data: string) {
		const id = randomUUID();
		await writeFile(this.imagePath(id), Buffer.from(data, "base64"), {
			mode: 0o600,
			flag: "wx",
		});
		return id;
	}
	async image(id: string) {
		const handle = await file(this.imagePath(id), constants.O_RDONLY);
		try {
			return await handle.readFile("base64");
		} finally {
			await handle.close();
		}
	}
	async save(m: Message, question: Question) {
		if (
			m.role === "user" &&
			Array.isArray(m.content) &&
			question.images?.length
		) {
			m = {
				...m,
				content: [
					...m.content.filter((p) => p.type === "text"),
					...questionImages(question),
				],
			};
		}
		if (m.role === "toolResult" && !m.isError) {
			m = {
				...m,
				content: await Promise.all(
					m.content.map(async (p) =>
						p.type === "image"
							? { ...p, data: await this.storeImage(p.data) }
							: p,
					),
				),
			};
		}
		const message = persisted(m);
		await this.append({ type: "message", message });
		return message;
	}
	async expand(messages: Message[], vision: boolean) {
		return Promise.all(
			messages.map(async (m): Promise<Message> => {
				if (
					(m.role !== "user" && m.role !== "toolResult") ||
					typeof m.content === "string"
				)
					return m;
				const content = await Promise.all(
					m.content.map(async (part) => {
						if (part.type !== "image") return part;
						if (!vision) return { type: "text" as const, text: "[图片]" };

						return { ...part, data: await this.image(part.data) };
					}),
				);
				return { ...m, content };
			}),
		);
	}
	append(entry: Entry) {
		this.tail = this.tail
			.then(async () => {
				const data = await file(
					this.path,
					constants.O_APPEND | constants.O_WRONLY,
				);
				try {
					await data.writeFile(`${JSON.stringify(entry)}\n`);
				} finally {
					await data.close();
				}
			})
			.catch(failure);
		return this.tail;
	}
}
