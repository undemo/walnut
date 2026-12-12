import { createRequire } from "node:module";

const binding: typeof import("./binding.d.ts") = createRequire(import.meta.url)(
	"/build/leaf.node",
);
export const {
	NativeCandidate,
	Cancellation,
	NativeLive,
	NativeBuild,
	NativeBlocks,
	cropSnapshot,
	ProjectWatcher,
	byteOffset,
	utf16Offset,
} = binding;

export type {
	MapOptions,
	NativeFrozen,
	NativeImage,
	NativeLocator,
	NativePacket,
	NativeSource,
} from "./binding.d.ts";
