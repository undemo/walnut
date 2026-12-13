import { build } from "vite";

await build({
	root: "packages/web",
	build: {
		outDir: "/build/leaf-web",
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
