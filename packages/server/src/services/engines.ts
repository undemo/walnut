import {
	type Cancellation,
	NativeBuild,
	NativeLive,
	type NativePacket,
	type NativeSource,
} from "@leaf/native";
export interface FullResult {
	frame(): NativePacket;
	readonly stats: unknown;
}
export interface Candidate {
	compile(cancel: InstanceType<typeof Cancellation>): Promise<NativePacket>;
	close(): Promise<void>;
}
export interface LiveSession {
	submit(
		revision: number,
		sources: NativeSource[],
		external: string[],
		visible: number,
	): Promise<void>;
	restart(revision: number): Promise<void>;
	next(
		cancel?: InstanceType<typeof Cancellation>,
	): Promise<NativePacket | null>;
	candidate(
		revision: number,
		dpi: number,
		build?: FullResult,
	): Promise<Candidate>;
	promote(candidate: Candidate): void;
	stop(): Promise<void>;
}
export interface Engines {
	open(root: string, dpi: number): Promise<LiveSession>;
	build(
		root: string,
		revision: number,
		dpi: number,
		fallback: boolean,
		cancel: InstanceType<typeof Cancellation>,
	): Promise<FullResult>;
}
export const nativeEngines: Engines = {
	open: (root, dpi) => NativeLive.open(root, dpi),
	build: (...args) => NativeBuild.run(...args),
};
