import { createHash, hash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { NativeBuild, type NativePacket } from "@leaf/native";
import { type PreviewFrame, rawFrame } from "@leaf/protocol";
import type { Logger } from "pino";
import writeAtomic from "write-file-atomic";
import { z } from "zod";
import { fingerprint, sourcePath } from "../workspace/files.ts";
import type { Revision } from "./convergence.ts";
import { renderPdfPage } from "./images.ts";
import type { Inputs } from "./inputs.ts";

const header = z.object({
	key: z.string(),
	root: z.string(),
	length: z.number().int().positive(),
	frame: rawFrame,
	position: z
		.object({ page: z.number().int().positive(), offset: z.number() })
		.optional(),
});

export class PreviewCache {
	private file: string;
	private log: Logger;
	private inputs: Inputs;
	private fonts: () => string;
	private saved = 0;
	private hashes = new Map<string, { stamp: string; digest: string }>();
	private checksum(path: string) {
		const stamp = fingerprint(statSync(path, { bigint: true }), true);
		const entry = this.hashes.get(path);
		if (entry?.stamp === stamp) return entry.digest;
		const digest = hash("sha256", readFileSync(path));
		this.hashes.set(path, { stamp, digest });
		return digest;
	}
	position: PreviewFrame["position"];
	constructor(
		inputs: Inputs,
		root: string,
		translated: boolean,
		fonts: () => string,
		log: Logger,
	) {
		this.inputs = inputs;
		this.fonts = fonts;
		this.log = log;
		this.file = join(
			root,
			".leaf",
			"cache",
			translated ? "translation.preview" : "original.preview",
		);
	}
	private safe() {
		const dir = join(this.file, "..");
		return [join(dir, ".."), dir, this.file].every(
			(path) => !lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink(),
		);
	}
	key = () => {
		const digest = createHash("sha256").update(this.fonts());
		for (const { path } of this.inputs.list()) {
			digest
				.update(JSON.stringify(path))
				.update(this.checksum(sourcePath(this.inputs.root, path)));
		}
		return digest.digest("hex");
	};
	restore(job: Revision) {
		try {
			if (!this.safe() || !lstatSync(this.file, { throwIfNoEntry: false }))
				return;
			const buffer = readFileSync(this.file);
			const start = buffer.indexOf(10) + 1;
			const meta = header.parse(JSON.parse(buffer.toString("utf8", 0, start)));
			if (meta.key !== this.key()) return;
			const pdf = buffer.subarray(start, start + meta.length);
			const sync = buffer.subarray(start + meta.length);
			if (!sync.length || pdf.length !== meta.length) return;
			const frame = {
				...meta.frame,
				revision: job.id,
				pages: meta.frame.pages.map((p) => ({
					...p,
					hash: hash("sha256", `${meta.key}:${p.index}`).slice(0, 32),
				})),
			};
			const packet: NativePacket = {
				data: { kind: "frame", frame },
				images: frame.pages.map((p) => ({
					release() {},
					render: (scale: number) => renderPdfPage(pdf, p.index, scale),
				})),
			};
			job.fingerprint = meta.key;
			job.readPdf = async () => pdf;
			job.readSync = () => sync;
			this.position = meta.position;
			this.saved = job.id;
			this.log.info("preview.restored");
			return {
				packet,
				prepare: (paths: string[], cancel: Revision["cancel"]) =>
					NativeBuild.restoreLocator(meta.root, pdf, sync, paths, cancel),
			};
		} catch (err) {
			this.log.warn({ err }, "preview.cache.read");
			return;
		}
	}
	remember(position: NonNullable<PreviewFrame["position"]>) {
		this.position = position;
		this.saved = 0;
	}
	async save(job: Revision, frame: PreviewFrame) {
		if (
			this.saved === job.id ||
			!job.fingerprint ||
			!job.readSync ||
			!job.readPdf
		)
			return;
		try {
			const pdf = await job.readPdf(),
				sync = job.readSync();
			if (!sync.length || !this.safe()) return;
			const meta = {
				key: job.fingerprint,
				root: this.inputs.root,
				frame: rawFrame.parse(frame),
				length: pdf.length,
				position: this.position,
			};
			mkdirSync(join(this.file, ".."), { recursive: true });
			await writeAtomic(
				this.file,
				Buffer.concat([Buffer.from(`${JSON.stringify(meta)}\n`), pdf, sync]),
			);
			if (meta.position === this.position) this.saved = job.id;
		} catch (err) {
			this.log.warn({ err }, "preview.cache.write");
		}
	}
}
