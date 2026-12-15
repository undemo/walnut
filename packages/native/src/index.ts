import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";

let nativePath = "/build/leaf.node";
if (process.platform === "win32") {
	nativePath =
		process.env.LEAF_NATIVE_PATH ?? resolve("out/win/stage/native/leaf.node");
	process.env.LEAF_TEX_BUNDLE ??= resolve(dirname(nativePath), "../tex");
	process.env.LEAF_TEX_BUNDLE_URL ??= pathToFileURL(
		process.env.LEAF_TEX_BUNDLE,
	).href;
}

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
