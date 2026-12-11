import { createRequire } from "node:module";

const binding: typeof import("./binding.d.ts") = createRequire(import.meta.url)(
	"/build/leaf.node",
);
export const {
	Cancellation,
	NativeFullBuild,
	ProjectWatcher,
	byteOffset,
	utf16Offset,
} = binding;
