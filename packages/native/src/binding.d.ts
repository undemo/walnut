export interface NativeSource {
	path: string;
	text: string;
}
export interface NativePacket {
	data: unknown;
	images: Array<NativeImage>;
}
export declare function byteOffset(text: string, units: number): number;
export declare function utf16Offset(text: string, byte: number): number;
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
	restart(revision: number): Promise<void>;
	stop(): Promise<void>;
}
export declare class NativeCandidate {
	compile(cancel: Cancellation): Promise<NativePacket>;
	close(): Promise<void>;
}
export declare class NativeBuild {
	static run(
		root: string,
		revision: number,
		dpi: number,
		fallback: boolean,
		cancel: Cancellation,
	): Promise<NativeBuild>;
	frame(): NativePacket;
	get stats(): unknown;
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
