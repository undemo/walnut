import { createRequire } from "node:module";

const binding: typeof import("./binding.d.ts") = createRequire(import.meta.url)(
	"/build/leaf.node",
);
export const {
	Cancellation,
	NativeLive,
	NativeBuild,
	ProjectWatcher,
	byteOffset,
	utf16Offset,
} = binding;

export type {
	NativeCandidate,
	NativeImage,
	NativePacket,
	NativeSource,
} from "./binding.d.ts";
