import {
	type Cancellation,
	NativeBuild,
	NativeCandidate,
	type NativeFrozen,
	NativeLive,
	type NativePacket,
	type NativeSource,
} from "@leaf/native";
export interface FullResult {
	readonly inputs?: string[] | null;
	readPdf?(): Promise<Buffer>;
	readSync?(): Buffer;
	prepare?: NativeFrozen["prepare"];
	frame(): NativePacket;
	readonly stats: unknown;
}
export interface Candidate {
	freeze?(): NativeFrozen | null;
	compile(cancel: InstanceType<typeof Cancellation>): Promise<NativePacket>;
	close(): Promise<void>;
}
export interface LiveSession {
	locationMap?: InstanceType<typeof NativeLive>["locationMap"];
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
export function nativeEngines(fonts: () => NativeSource[]): Engines {
	return {
		open: async (root, dpi) => {
			const live = await NativeLive.open(root, dpi, fonts());
			return {
				submit: live.submit.bind(live),
				next: live.next.bind(live),
				restart: live.restart.bind(live),
				stop: live.stop.bind(live),
				locationMap: live.locationMap.bind(live),
				candidate: (rev, density, build) =>
					live.candidate(
						rev,
						density,
						build instanceof NativeBuild ? build : undefined,
					),
				promote: (candidate) => {
					if (!(candidate instanceof NativeCandidate))
						throw Error("候选引擎类型不匹配");
					live.promote(candidate);
				},
			};
		},
		build: (...args) => NativeBuild.run(...args, fonts()),
	};
}
