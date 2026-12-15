import { createRequire } from "node:module";
import { resolve } from "node:path";

const nativePath =
	process.platform === "win32"
		? (process.env.LEAF_NATIVE_PATH ??
			resolve("out/win/stage/native/leaf.node"))
		: "/build/leaf.node";

const binding: typeof import("./binding.d.ts") = createRequire(import.meta.url)(
	nativePath,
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
