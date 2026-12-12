export interface NativeSplice {
	from: number;
	to: number;
	insert: string;
}
export interface NativeWrite {
	path: string;
	text: string;
	edits?: Array<NativeSplice>;
}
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
export declare function byteOffset(text: string, units: number): number;
export declare function utf16Offset(text: string, byte: number): number;
export declare class NativeBuild {
	static run(
		root: string,
		revision: number,
		dpi: number,
		fallback: boolean,
		cancel: Cancellation,
	): Promise<NativeBuild>;
	frame(): NativePacket;
	prepare(
		paths: Array<string>,
		cancel: Cancellation,
	): Promise<NativeLocator | null>;
	get stats(): unknown;
}
export declare class NativeBlocks {
	static open(root: string, paths: Array<string>): Promise<NativeBlocks>;
	update(
		sources: Array<NativeWrite>,
		removed: Array<string>,
		save?: Array<string> | undefined | null,
	): Promise<void>;
	blocks(path: string): Promise<unknown>;
	resolve(input: unknown): Promise<unknown>;
	line(path: string, line: number): Promise<unknown>;
}
/** Blocking workers deliver ordered page events and release the session when an edit is cancelled. */
export declare class NativeLive {
	static open(root: string, dpi: number): Promise<NativeLive>;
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
