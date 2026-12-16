import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { translationRoute } from "@leaf/bilingual";
import {
	type FilePath,
	LeafError,
	type Payload,
	type PreviewFrame,
} from "@leaf/protocol";
import type { Logger } from "pino";
import { sourcePath } from "../workspace/files.ts";
import { Workspace } from "../workspace/workspace.ts";
import { loadTable, shadow } from "./bilingual/storage.ts";
import { nativeEngines } from "./engines.ts";
import { PreviewService } from "./preview.ts";
import type { TexProject } from "./tex/project.ts";

/** TeX keeps its normal relative paths. Only registered manuscript files use the translated text. */
export class Translated {
	private readonly root = mkdtempSync(join(tmpdir(), "walnut-translation-"));
	private readonly source: Workspace;
	private readonly mirror: Workspace;
	readonly preview: PreviewService;
	private paths = new Set<string>();
	private chinese = false;
	private timer: ReturnType<typeof setTimeout> | undefined;
	constructor(
		source: Workspace,
		resources: TexProject,
		log: Logger,
		publish: (frame: PreviewFrame) => void,
		started: (revision: number) => void,
	) {
		this.source = source;
		try {
			this.sync();
			if (!this.paths.size) throw new LeafError("file_unavailable", "尚无译稿");
			this.mirror = new Workspace(this.root);
			this.preview = new PreviewService(
				this.mirror,
				nativeEngines(() => resources.fonts),
				log,
				publish,
				180,
				resources.translation,
				source.root,
				started,
			);
		} catch (error) {
			rmSync(this.root, { force: true, recursive: true });
			throw error;
		}
		source.on("change", (e) => this.update(e.path));
		source.on("files", this.files);
	}
	private sync() {
		const table = loadTable(this.source.root);
		this.paths = new Set(Object.keys(table?.files ?? {}));
		this.chinese =
			!!table && translationRoute(table, "en").targetLanguage === "zh";
		for (const { path } of this.source.list()) this.copy(path);
	}
	private copy(path: FilePath) {
		const target = join(this.root, path);
		mkdirSync(dirname(target), { recursive: true });
		if (!this.paths.has(path)) {
			if (this.source.isOpen(path))
				writeFileSync(target, this.source.read(path).text);
			else copyFileSync(sourcePath(this.source.root, path), target);
			return;
		}
		let text = this.source.read(shadow(path)).text;
		if (
			this.chinese &&
			path === this.source.mainFile &&
			!/ctex|xeCJK|setCJKmainfont/.test(text)
		)
			text = text.replace(
				/\\begin\s*\{document\}/,
				"\\usepackage[scheme=plain]{ctex}$&",
			);
		writeFileSync(target, text);
	}
	private update(path: FilePath) {
		const translated = path.startsWith(".leaf/zh/");
		const logical = translated ? path.slice(9) : path;
		if (translated !== this.paths.has(logical)) return;
		try {
			const entry = this.source.list().find((f) => f.path === logical);
			if (entry) this.copy(entry.path);
			this.mirror.scan("notify");
			if (entry) this.mirror.emit("saved", entry.path);
		} catch (error) {
			this.source.emit("fault", error);
		}
	}
	private files = (event: Payload<"fs.changed">) => {
		if (!event.added.length && !event.removed.length) {
			for (const path of event.modified) this.update(path);
			return;
		}
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			try {
				const paths = new Set(this.source.list().map((f) => f.path));
				for (const { path } of this.mirror.list())
					if (!paths.has(path)) rmSync(join(this.root, path), { force: true });
				this.sync();
				this.mirror.scan("notify");
			} catch (error) {
				this.source.emit("fault", error);
			}
		}, 50);
	};
	async close() {
		clearTimeout(this.timer);
		await this.preview.save();
		await this.preview.close();
		await this.mirror.close();
		rmSync(this.root, { recursive: true, force: true });
	}
}
