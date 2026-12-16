import { randomUUID } from "node:crypto";
import {
	LeafError,
	type TexDecision,
	type TexProgress,
	type TexState,
} from "@leaf/protocol";
import type { TexPackage } from "./catalog.ts";
import { type FontChoice, fontFiles, systems } from "./fonts.ts";
import { IntegrityError } from "./mirror.ts";
import {
	download,
	large,
	type Miss,
	missing,
	missingStyle,
	type Notes,
	resolve,
	suggestion,
	total,
} from "./resolve.ts";
import type { TexService, Usage } from "./service.ts";

type Issue = NonNullable<TexState["issue"]>;
type Choice = {
	packages: TexPackage[];
	replacement?: TexPackage | undefined;
	alias?: FontChoice | undefined;
	font?: Extract<Miss, { font: string }> | undefined;
};

/** The two previews can finish in either order. Only the affected manuscript can clear its request. */
export class TexProject {
	readonly source: TexDocument;
	readonly translation: TexDocument;
	readonly service: TexService;
	readonly path: string;
	readonly usage: Usage;
	private readonly notify: (state: TexState) => void;
	readonly restart: () => void;
	private prefetch: TexProgress[];
	constructor(
		service: TexService,
		path: string,
		notify: (state: TexState) => void,
		restart: () => void,
	) {
		this.service = service;
		this.path = path;
		this.notify = notify;
		this.restart = restart;
		this.usage = service.usage(path);
		this.prefetch = service.progress(path);
		this.source = new TexDocument(this);
		this.translation = new TexDocument(this);
	}
	get current(): TexState {
		return {
			issue: [this.source.issue, this.translation.issue].find(
				(issue) =>
					issue &&
					(issue.kind === "commercial" ||
						issue.items.some((item) => !this.service.store.has(item.name))),
			),
			hints: this.source.hints,
			translationHints: this.translation.hints,
			prefetch: this.prefetch,
		};
	}
	get fonts() {
		return fontFiles(this.usage.fonts);
	}
	progress(prefetch: TexProgress[]) {
		this.prefetch = prefetch;
		this.changed();
	}
	changed() {
		this.notify(this.current);
	}
	record() {
		this.service.record(
			this.path,
			[...this.source.inputs, ...this.translation.inputs],
			this.usage,
		);
	}
	installed(names: Set<string>) {
		if (
			this.source.needs(names) ||
			this.translation.needs(names) ||
			this.usage.used.some((n) => names.has(n))
		)
			this.restart();
	}
	decide(decision: TexDecision) {
		return (
			this.translation.issue?.id === decision.id
				? this.translation
				: this.source
		).decide(decision);
	}
	close() {
		this.source.clear();
		this.translation.clear();
		this.service.release(this.path);
	}
}

const categories = {
	fonts: "字体",
	packages: "宏包",
	bibliography: "参考文献样式",
	other: "TeX 资源",
};
function display(pkg: TexPackage) {
	const category =
		pkg.category === "fonts" && /中文|汉字/.test(pkg.description)
			? "中文字体"
			: categories[pkg.category];
	const label =
		pkg.category === "fonts"
			? pkg.name.charAt(0).toUpperCase() + pkg.name.slice(1)
			: pkg.description || pkg.name;
	return { category, label };
}

export class TexDocument {
	private readonly project: TexProject;
	private readonly service: TexService;
	private readonly usage: Usage;
	private view: string;
	private needed: string[] = [];
	private pending: Choice | undefined;
	private transfer: AbortController | undefined;
	issue: Issue | undefined;
	hints: TexState["hints"] = [];
	inputs: string[] = [];
	constructor(project: TexProject) {
		this.project = project;
		this.service = project.service;
		this.usage = project.usage;
		this.view = this.service.store.view;
	}
	get fontKey() {
		return JSON.stringify([this.service.store.system, this.usage.fonts]);
	}
	private reload() {
		// The next PDF replaces this provisional reference with its actual inputs.
		const requested = this.needed[0];
		if (
			requested &&
			this.service.store.has(requested) &&
			!this.usage.used.includes(requested)
		) {
			this.usage.used.push(requested);
			this.service.save(this.project.path, this.usage);
		}
		this.view = this.service.store.view;
		this.clear();
		this.project.restart();
	}
	clear() {
		this.needed = [];
		this.pending = undefined;
		this.transfer?.abort();
		if (this.issue || this.hints.length) {
			this.issue = undefined;
			this.hints = [];
			this.project.changed();
		}
	}
	needs(names: Set<string>) {
		return (
			this.needed.some((n) => names.has(n)) ||
			this.hints.some((h) => names.has(h.name))
		);
	}
	async compiled(
		inputs: string[] | null,
		notes: Notes,
		live: Miss | undefined,
		current: () => boolean,
	) {
		if (inputs) {
			this.inputs = inputs;
			this.project.record();
		}
		const style = missingStyle(notes);
		if (inputs && !style) return this.success(notes, current);
		const miss = style ?? missing(notes) ?? live;
		if (!miss) {
			this.clear();
			return;
		}
		await this.resolve(miss, current);
	}
	private async success(notes: Notes, current: () => boolean) {
		this.clear();
		if (
			notes.some((n) =>
				/Missing character:|font.*(?:substitut|not available|undefined|not found)/i.test(
					n.message,
				),
			)
		) {
			const catalog = await this.service.store.catalog();
			if (!current()) return;
			const hints = notes.flatMap((n, index) => {
				const pkg = suggestion(n.message, catalog);
				return pkg && !this.service.store.has(pkg.name)
					? [{ index, ...download(pkg) }]
					: [];
			});
			if (hints.length) {
				this.hints = hints;
				this.project.changed();
			}
		}
	}
	private async resolve(miss: Miss, current: () => boolean) {
		const store = this.service.store;
		const choice = resolve(await this.service.catalog(), miss);
		if (!current()) return;
		if (!choice) {
			this.clear();
			return;
		}
		const packages = choice.packages.filter((p) => !store.has(p.name));
		const { alias } = choice;
		if (
			this.pending &&
			this.issue &&
			this.needed.join() === packages.map((p) => p.name).join() &&
			this.pending.alias?.font === alias?.font
		)
			return;
		this.clear();
		this.needed = packages.map((p) => p.name);
		if (choice.commercial) {
			if (!this.usage.fonts.some((f) => f.font === alias?.font))
				this.prompt("commercial", {
					packages,
					alias,
					replacement: choice.packages[0],
				});
			return;
		}
		if (!packages.length) {
			if (alias && !this.usage.fonts.some((f) => f.font === alias.font)) {
				this.use(alias);
				this.reload();
			} else if (this.view !== store.view) this.reload();
			return;
		}
		const requested = {
			packages,
			alias,
			font: "font" in miss ? miss : undefined,
		};
		if (total(packages.map(download)) >= large) {
			this.prompt("large", requested);
			return;
		}
		await this.acquire(requested, current);
	}
	private prompt(kind: Issue["kind"], choice: Choice) {
		this.pending = choice;
		const system = this.service.store.system;
		const font = choice.font?.font ?? choice.alias?.font;
		const pkg = choice.replacement ?? choice.packages[0];
		if (!pkg) return;
		this.issue = {
			...display(pkg),
			id: randomUUID(),
			kind,
			items: choice.packages.map(download),
			font,
			system:
				system && font && (choice.alias || choice.font?.fontset)
					? systems[system]
					: undefined,
		};
		this.project.changed();
	}
	async decide({ id, choice }: TexDecision) {
		const request = this.pending,
			issue = this.issue;
		if (!request || issue?.id !== id)
			throw new LeafError("version_conflict", "资源需求已变化");
		if (choice === "cancel") {
			this.transfer?.abort();
			return;
		}
		if (this.transfer) return;
		if (choice === "system") {
			const target = this.service.store.system;
			const source = request.alias ?? request.font;
			if (!source || !target || !issue.system)
				throw new LeafError("invalid_params", "无法使用系统字体");
			this.use({ ...source, target });
			this.reload();
			return true;
		}
		const transfer = new AbortController();
		this.transfer = transfer;
		this.issue = { ...issue, installing: true };
		this.project.changed();
		try {
			return await this.acquire(
				request,
				() => this.pending === request,
				transfer.signal,
			);
		} finally {
			this.transfer = undefined;
			if (this.issue?.id === id) {
				this.issue = issue;
				this.project.changed();
			}
		}
	}
	private use(alias: FontChoice) {
		this.usage.fonts = this.usage.fonts.filter((f) => f.font !== alias.font);
		this.usage.fonts.push(alias);
		this.service.save(this.project.path, this.usage);
	}
	private async acquire(
		request: Choice,
		current: () => boolean,
		signal?: AbortSignal,
	) {
		try {
			await this.service.fetch(request.packages, this.project, signal);
			if (!current()) return;
			if (request.alias) this.use(request.alias);
			this.reload();
			return true;
		} catch (err) {
			if (!current() || signal?.aborted) return;
			this.service.log.warn({ err }, "tex.download");
			this.prompt(
				err instanceof IntegrityError
					? "damaged"
					: err instanceof AggregateError
						? "offline"
						: "failed",
				request,
			);
		}
	}
}
