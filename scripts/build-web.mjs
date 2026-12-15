import { resolve } from "node:path";
import { build } from "vite";

await build({
	root: "packages/web",
	build: {
		outDir:
			process.env.LEAF_WEB_DIR ??
			(process.platform === "win32"
				? resolve("out/win/stage/web")
				: "/build/leaf-web"),
		emptyOutDir: false,
		rollupOptions: {
			output: {
				manualChunks: {
					dockview: ["dockview-react"],
					view: ["@codemirror/state", "@codemirror/view"],
					editor: [
						"codemirror",
						"@codemirror/collab",
						"@codemirror/legacy-modes/mode/stex",
					],
					react: ["react", "react-dom/client"],
					protocol: ["@leaf/protocol"],
				},
			},
		},
	},
});
