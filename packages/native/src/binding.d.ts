export interface NativeSplice {
	from: number;
	to: number;
	insert: string;
}
export interface NativeWrite {
	path: string;
	text: string;
	edits?: Array<NativeSplice>;
	entries?: string;
	previous?: string;
}
export declare function ignoreUpdate(text: string): string | null;
export interface NativeSource {
	path: string;
	text: string;
}
export interface SourceLines {
	path: string;
	lines: Array<number>;
}
export interface MapOptions {
	source?: SourceLines;
	retained: boolean;
	page?: number;
	hash?: string;
	waitMs: number;
}
export declare function cropSnapshot(
	image: Buffer,
	width: number,
	height: number,
	rect: unknown,
): Promise<Buffer>;
export interface NativePacket {
	data: unknown;
	images: Array<NativeImage>;
}
export interface NativeFileWrite {
	path: string;
	bytes?: Buffer;
	executable: boolean;
	expected?: string;
	entries?: string;
}
export interface NativePlan {
	tree: string;
	files: unknown;
	writes: Array<NativeFileWrite>;
}
export declare function exportWord(
	root: string,
	cancel: Cancellation,
): Promise<Buffer>;
export declare function byteOffset(text: string, units: number): number;
export declare function utf16Offset(text: string, byte: number): number;
export declare class NativeBuild {
	readSync(): Buffer;
	static restoreLocator(
		root: string,
		pdf: Buffer,
		sync: Buffer,
		paths: string[],
		cancel: Cancellation,
	): Promise<NativeLocator>;
	static run(
		root: string,
		revision: number,
		dpi: number,
		fallback: boolean,
		cancel: Cancellation,
		fonts?: Array<NativeSource> | undefined | null,
	): Promise<NativeBuild>;
	frame(): NativePacket;
	/** Return the full vector document of this build on demand. */
	readPdf(): Promise<Buffer>;
	prepare(
		paths: Array<string>,
		cancel: Cancellation,
	): Promise<NativeLocator | null>;
	get stats(): unknown;
	/** Input files from the completed PDF, absent when TeX failed. */
	get inputs(): Array<string> | null;
}
export declare class NativeCatalog {}
export declare class NativeBlocks {
	freeze(): Promise<NativeCatalog>;
	static open(root: string, paths: Array<string>): Promise<NativeBlocks>;
	update(
		sources: Array<NativeWrite>,
		removed: Array<string>,
		save?: Array<string> | undefined | null,
	): Promise<void>;
	blocks(path: string): Promise<unknown>;
	selection(path: string, from: number, to: number): Promise<unknown>;
	resolve(input: unknown): Promise<unknown>;
	line(path: string, line: number): Promise<unknown>;
}
export declare class NativeHistory {
	static open(root: string, init: boolean): Promise<NativeHistory>;
	scan(required?: Array<string> | undefined | null): Promise<NativeScan>;
	capture(
		scan: NativeScan,
		unsaved: Record<string, string>,
		blocks: NativeCatalog,
	): Promise<NativeView>;
	list(
		path?: string | undefined | null,
		cursor?: string | undefined | null,
		limit?: number | undefined | null,
	): Promise<unknown>;
	diff(
		from: string,
		to: string,
		path?: string | undefined | null,
		current?: NativeView | undefined | null,
	): Promise<unknown>;
	snapshot(view: NativeView, source: string): Promise<unknown>;
	milestone(view: NativeView, name: string): Promise<unknown>;
	plan(
		view: NativeView,
		currentTree: string,
		entry: string,
		path?: string | undefined | null,
		blockId?: string | undefined | null,
	): Promise<NativePlan>;
	afterTree(
		view: NativeView,
		tree: string,
		blocks: NativeCatalog,
	): Promise<string>;
}
export declare class NativeScan {
	get oversized(): Array<string>;
}
export declare class NativeView {}
/** Blocking workers deliver ordered page events and release the session when an edit is cancelled. */
export declare class NativeLive {
	static open(
		root: string,
		dpi: number,
		fonts?: Array<NativeSource> | undefined | null,
	): Promise<NativeLive>;
	submit(
		revision: number,
		texts: Array<NativeSource>,
		external: Array<string>,
		visible: number,
	): Promise<void>;
	next(cancel?: Cancellation | undefined | null): Promise<NativePacket | null>;
	candidate(
		revision: number,
		dpi: number,
		build?: NativeBuild | undefined | null,
	): Promise<NativeCandidate>;
	/** The JS scheduler calls this only after the live and private runs have completed. */
	promote(candidate: NativeCandidate): void;
	locationMap(
		revision: number,
		paths: Array<string>,
		cancel: Cancellation,
		options: MapOptions,
	): Promise<NativeLocator | null>;
	restart(revision: number): Promise<void>;
	stop(): Promise<void>;
}
export declare class NativeCandidate {
	compile(cancel: Cancellation): Promise<NativePacket>;
	freeze(): NativeFrozen | null;
	close(): Promise<void>;
}
export declare class NativeFrozen {
	close(): void;
	prepare(
		paths: Array<string>,
		cancel: Cancellation,
	): Promise<NativeLocator | null>;
}
export declare class NativeLocator {
	close(): void;
	highlights(path: string, lines: Array<number>): Promise<unknown>;
	pageLines(page: number): Promise<unknown>;
	backward(page: number, x: number, y: number): Promise<unknown>;
	select(
		page: number,
		width: number,
		height: number,
		rect: unknown,
		docs: NativeBlocks,
		cancel: Cancellation,
	): Promise<unknown>;
}
/** Immutable renderer lease. HTTP can keep its own reference across a frame change. */
export declare class NativeImage {
	render(scale: number): Promise<Buffer>;
	release(): void;
}
/** Cancel an in-flight compiler process, including native thread-pool work. */
export declare class Cancellation {
	constructor();
	cancel(): void;
}
/** Coalesce filesystem events until the workspace consumes them. */
export declare class ProjectWatcher {
	constructor(root: string);
	changed(): boolean;
}
