export declare function byteOffset(text: string, units: number): number;
export declare function utf16Offset(text: string, byte: number): number;
/** Cancel an in-flight compiler process, including native thread-pool work. */
export declare class Cancellation {
	constructor();
	cancel(): void;
}
/** Owned project engine. Blocking subprocess work runs off the JS event loop. */
export declare class NativeFullBuild {
	constructor(root: string);
	update(cancel: Cancellation): Promise<unknown>;
	render(hash: string, scale: number): Promise<Buffer>;
}
/** Coalesce filesystem events until the workspace consumes them. */
export declare class ProjectWatcher {
	constructor(root: string);
	changed(): boolean;
}
