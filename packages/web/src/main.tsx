import { RpcClient } from "@leaf/protocol";
import { createRoot } from "react-dom/client";
import { App } from "./app.tsx";
import { WorkspaceView } from "./store.ts";
import "./style.css";
const root = document.getElementById("root");
if (root) {
	const workspace = new WorkspaceView(new RpcClient(new URL(location.href)));
	createRoot(root).render(<App workspace={workspace} />);
	void workspace.start();
}
