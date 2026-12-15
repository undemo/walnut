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
	alias?: FontChoice | undefined;
	font?: Extract<Miss, { font: string }> | undefined;
};

/** Only the background PDF attempt can confirm a miss. Successful Live frames bypass this class. */
export class TexProject {
	private readonly service: TexService;
	private readonly path: string;
	private readonly notify: (state: TexState) => void;
	private readonly restart: () => void;
	private readonly usage: Usage;
	private view: string;
	private needed: string[] = [];
	private pending: Choice | undefined;
	private state: TexState;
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
		this.view = service.store.view;
		this.state = { hints: [], prefetch: service.progress(path) };
	}
	get current() {
		return this.state;
	}
	get fontKey() {
		return JSON.stringify([this.service.store.system, this.usage.fonts]);
	}
	get fonts() {
		return fontFiles(this.usage.fonts);
	}
	progress(prefetch: TexProgress[]) {
		this.update({ ...this.state, prefetch });
	}
	private update(state: TexState) {
		this.state = state;
		this.notify(state);
	}
	close() {
		this.pending = undefined;
		this.service.release(this.path);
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
			this.service.save(this.path, this.usage);
		}
		this.view = this.service.store.view;
		this.clear();
		this.restart();
	}
	private clear() {
		this.needed = [];
		this.pending = undefined;
		if (this.state.issue || this.state.hints.length)
			this.update({ hints: [], prefetch: this.state.prefetch });
	}
	installed(names: Set<string>) {
		if (
			this.needed.some((n) => names.has(n)) ||
			this.state.hints.some((h) => names.has(h.name)) ||
			this.usage.used.some((n) => names.has(n))
		)
			this.reload();
	}
	async compiled(
		inputs: string[] | null,
		notes: Notes,
		live: Miss | undefined,
		current: () => boolean,
	) {
		if (inputs) this.service.record(this.path, inputs, this.usage);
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
			if (hints.length) this.update({ ...this.state, hints });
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
			this.state.issue &&
			this.needed.join() === packages.map((p) => p.name).join() &&
			this.pending.alias?.font === alias?.font
		)
			return;
		this.clear();
		this.needed = packages.map((p) => p.name);
		if (choice.commercial) {
			if (!this.usage.fonts.some((f) => f.font === alias?.font))
				this.prompt("commercial", { packages, alias });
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
		const issue: Issue = {
			id: randomUUID(),
			kind,
			items: choice.packages.map(download),
			font,
			system:
				system && font && (choice.alias || choice.font?.fontset)
					? systems[system]
					: undefined,
		};
		this.update({ ...this.state, issue });
	}
	async decide({ id, choice }: TexDecision) {
		const request = this.pending,
			issue = this.state.issue;
		if (!request || issue?.id !== id)
			throw new LeafError("version_conflict", "资源需求已变化");
		if (choice === "system") {
			const target = this.service.store.system;
			const source = request.alias ?? request.font;
			if (!source || !target || !issue.system)
				throw new LeafError("invalid_params", "无法使用系统字体");
			this.use({ ...source, target });
			this.reload();
			return;
		}
		await this.acquire(request, () => this.pending === request);
	}
	private use(alias: FontChoice) {
		this.usage.fonts = this.usage.fonts.filter((f) => f.font !== alias.font);
		this.usage.fonts.push(alias);
		this.service.save(this.path, this.usage);
	}
	private async acquire(request: Choice, current: () => boolean) {
		try {
			await this.service.fetch(request.packages, this);
			if (!current()) return;
			if (request.alias) this.use(request.alias);
			this.reload();
		} catch (err) {
			if (!current()) return;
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
