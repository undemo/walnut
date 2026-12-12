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
	NativeHistory,
	ignoreUpdate,
	cropSnapshot,
	ProjectWatcher,
	byteOffset,
	utf16Offset,
} = binding;

export type {
	MapOptions,
	NativeCatalog,
	NativeFileWrite,
	NativeFrozen,
	NativeImage,
	NativeLocator,
	NativePacket,
	NativePlan,
	NativeSource,
	NativeView,
} from "./binding.d.ts";
