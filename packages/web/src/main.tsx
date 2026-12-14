import { LibraryClient, RpcClient } from "@leaf/protocol";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { Home } from "./library/Home.tsx";
import { WorkspaceView } from "./store.ts";
import "./theme/sky.css";
import "./theme/palettes.css";
import "./theme/base.css";
const root = document.getElementById("root");
if (root) {
	const address = new URL(location.href);
	const app = createRoot(root);
	if (
		address.searchParams.has("library") &&
		!address.searchParams.has("project")
	) {
		app.render(<Home library={new LibraryClient(address)} />);
	} else {
		const workspace = new WorkspaceView(new RpcClient(address));
		app.render(<App workspace={workspace} />);
		void workspace.start();
	}
}
