import { existsSync } from "node:fs";
import {
	mkdir,
	mkdtemp,
	readFile,
	rm,
	stat,
	writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import {
	basePackages,
	type Catalog,
	fileKey,
	fileOwners,
	type TexPackage,
} from "./catalog.ts";
import { type SystemFont, systemFont } from "./fonts.ts";
import {
	IntegrityError,
	Mirrors,
	type Progress,
	readCatalog,
} from "./mirror.ts";
import {
	type Current,
	extract,
	fingerprint,
	type Installed,
	publish,
	retire,
} from "./view.ts";

export const cache = join(
	process.env.XDG_CACHE_HOME ?? "/cache",
	"walnut-tex",
	"2026",
);
export const seed =
	process.env.LEAF_TEX_SEED ??
	join(process.env.XDG_CACHE_HOME ?? "/cache", "tex-base-2026");

async function batch<T>(
	items: TexPackage[],
	job: (pkg: TexPackage) => Promise<T>,
) {
	const results: T[] = [];
	for (let i = 0; i < items.length; i += 5) {
		const group = await Promise.allSettled(items.slice(i, i + 5).map(job));
		for (const result of group) {
			if (result.status === "rejected") throw result.reason;
			results.push(result.value);
		}
	}
	return results;
}

/** Build the offline payload once for all platforms. */
export async function buildSeed(dir: string, mirrors = new Mirrors()) {
	await mkdir(dir, { recursive: true });
	const catalog = await mirrors.index(join(dir, "index.xz"));
	const packages = basePackages.map((name) => catalog.package(name));
	await batch(packages, (p) =>
		mirrors.archive(p, join(dir, `${p.name}.tar.xz`)),
	);
	await writeFile(join(dir, "base.json"), JSON.stringify(packages));
}

export class TexStore {
	readonly root: string;
	readonly system: SystemFont | undefined;
	private readonly seed: string;
	private readonly mirrors: Mirrors;
	private current: Current | undefined;
	private catalogTask: Promise<Catalog> | undefined;
	private queue = Promise.resolve();
	private packages: Installed[] = [];
	private owners = fileOwners(this.packages);
	private constructor(
		root: string,
		base: string,
		mirrors: Mirrors,
		system: SystemFont | undefined,
	) {
		this.system = system;
		this.root = root;
		this.seed = base;
		this.mirrors = mirrors;
	}

	static async open(
		root = cache,
		base = seed,
		mirrors = new Mirrors(),
		system = systemFont(),
	) {
		const store = new TexStore(root, base, mirrors, system);
		await mkdir(root, { recursive: true });
		const pointer = join(root, "current.json");
		if (existsSync(pointer)) {
			const current: Current = JSON.parse(await readFile(pointer, "utf8"));
			store.current = current;
			store.packages = JSON.parse(
				await readFile(join(root, current.view, "installed.json"), "utf8"),
			);
		}
		const core: TexPackage[] = JSON.parse(
			await readFile(join(base, "base.json"), "utf8"),
		);
		const id = fingerprint(core, system);
		if (store.current?.base === id) store.owners = fileOwners(store.packages);
		else {
			const prepared = await store.prepare(core, async (p) =>
				join(base, `${p.name}.tar.xz`),
			);
			await store.commit([...prepared, ...store.installed], id);
		}
		return store;
	}

	get installed() {
		return this.packages.filter((p) => !basePackages.includes(p.name));
	}
	get view() {
		return join(this.root, this.current?.view ?? "");
	}
	has(name: string) {
		return this.packages.some((p) => p.name === name);
	}
	owner(filename: string) {
		return this.owners.get(fileKey(filename))?.pkg;
	}

	/** Browsing and resolving a real miss are the only users of the full index. */
	catalog() {
		const local = join(this.root, "index.xz");
		this.catalogTask ??= readCatalog(
			existsSync(local) ? local : join(this.seed, "index.xz"),
		);
		return this.catalogTask;
	}
	async refresh(signal?: AbortSignal) {
		const local = join(this.root, "index.xz");
		const { mtimeMs } = await stat(
			existsSync(local) ? local : join(this.seed, "index.xz"),
		);
		if (Date.now() - mtimeMs > 86400000) await this.reload(signal);
	}
	private async reload(signal?: AbortSignal) {
		const fresh = await this.mirrors.index(join(this.root, "index.xz"), signal);
		this.catalogTask = Promise.resolve(fresh);
		return fresh;
	}

	/** Serialize publications. A queued project reuses the previous project's downloads. */
	private update<T>(job: () => Promise<T>) {
		const result = this.queue.then(job);
		this.queue = result.then(
			() => {},
			() => {},
		);
		return result;
	}

	install(names: string[], progress?: Progress, signal?: AbortSignal) {
		return this.update(async () => {
			const missing = [...new Set(names)].filter((name) => !this.has(name));
			if (!missing.length) return [];
			const get = (catalog: Catalog) =>
				this.prepare(
					missing.map((name) => catalog.package(name)),
					async (pkg, folder) => {
						const file = join(folder, "archive.tar.xz");
						await this.mirrors.archive(pkg, file, signal, progress);
						return file;
					},
					signal,
				);
			let items: Installed[];
			try {
				items = await get(await this.catalog());
			} catch (error) {
				if (!(error instanceof IntegrityError)) throw error;
				items = await get(await this.reload(signal));
			}
			await this.commit([...this.packages, ...items]);
			return items;
		});
	}

	remove(name?: string, allowed = () => true) {
		return this.update(async () => {
			if (!allowed()) return;
			const keep = this.packages.filter(
				(p) =>
					basePackages.includes(p.name) ||
					(name !== undefined && p.name !== name),
			);
			if (keep.length !== this.packages.length) await this.commit(keep);
		});
	}

	private async prepare(
		items: TexPackage[],
		archive: (p: TexPackage, dir: string) => Promise<string>,
		signal?: AbortSignal,
	) {
		const folders: string[] = [];
		try {
			return await batch(items, async (pkg) => {
				const folder = await mkdtemp(join(this.root, "pkg-"));
				folders.push(folder);
				const file = await archive(pkg, folder);
				const result = await extract(file, folder, pkg);
				signal?.throwIfAborted();
				if (file === join(folder, "archive.tar.xz")) await rm(file);
				return result;
			});
		} catch (error) {
			await Promise.all(
				folders.map((p) => rm(p, { recursive: true, force: true })),
			);
			throw error;
		}
	}

	private async commit(packages: Installed[], base = this.current?.base ?? "") {
		const previous = this.current;
		const old = this.packages;
		try {
			this.current = await publish(this.root, packages, base, this.system);
		} catch (error) {
			await this.discard(packages, old);
			throw error;
		}
		this.packages = packages;
		this.owners = fileOwners(packages);
		if (previous) await retire(this.root, previous);
		await this.discard(old, packages);
	}

	private async discard(items: Installed[], keep: Installed[]) {
		for (const pkg of items) {
			if (!keep.includes(pkg))
				await rm(join(this.root, pkg.folder), { recursive: true, force: true });
		}
	}
}
