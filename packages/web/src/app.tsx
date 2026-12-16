import { useEffect, useLayoutEffect, useState } from "react";
import { useStore } from "zustand";
import { SelectionMenu } from "./agent-menu.tsx";
import { useDiagnostics } from "./editor/errors.tsx";
import { useTrial } from "./editor/Trial.tsx";
import { Transfers } from "./files.tsx";
import { useBlocks } from "./outline/model.ts";
import { Settings } from "./settings/Settings.tsx";
import { ActionDialog } from "./shell/ActionDialog.tsx";
import { AgentFloat } from "./shell/AgentFloat.tsx";
import { Footer } from "./shell/Diagnostics.tsx";
import { Dock } from "./shell/Dock.tsx";
import { Palette } from "./shell/Palette.tsx";
import { TexNotice } from "./shell/TexStatus.tsx";
import { Topbar } from "./shell/Topbar.tsx";
import { Studio, StudioContext, useStudio } from "./shell/workspace.ts";
import type { WorkspaceView } from "./store.ts";

function Workspace() {
	const studio = useStudio();
	const { ws } = studio;
	useTrial();
	useDiagnostics();
	useBlocks(ws);
	const agent = useStore(ws.agent.state, (s) => s.active);
	const overlay = useStore(studio.state, (s) => s.overlay);
	useEffect(() => {
		window.addEventListener("keyup", studio.release, true);
		window.addEventListener("blur", studio.release);
		window.addEventListener("keydown", studio.keyboard, true);

		return () => {
			window.removeEventListener("keyup", studio.release, true);
			window.removeEventListener("blur", studio.release);
			window.removeEventListener("keydown", studio.keyboard, true);
		};
	}, [studio]);
	return (
		<>
			<Topbar />
			<Dock />
			<Footer />
			<TexNotice />
			<SelectionMenu workspace={ws} />
			<Transfers workspace={ws} />
			<ActionDialog />
			{agent && <AgentFloat />}
			{overlay === "palette" && <Palette />}
			{(overlay === "settings" ||
				overlay === "models" ||
				overlay === "resources") && (
				<Settings
					initial={
						overlay === "models"
							? "Agent"
							: overlay === "resources"
								? "TeX 资源"
								: undefined
					}
					prefs={studio.prefs}
					studio={studio}
					close={() => studio.open(null)}
				/>
			)}
		</>
	);
}
export function App({ workspace }: { workspace: WorkspaceView }) {
	const [studio] = useState(() => new Studio(workspace));
	const loaded = useStore(workspace.history.state, (s) => !!s.repository);
	const error = useStore(workspace.store, (s) => s.error);
	useLayoutEffect(studio.prefs.mount, []);
	return (
		<StudioContext value={studio}>
			<main className="studio">
				{loaded ? (
					<Workspace />
				) : (
					<p className="empty">{error || "walnut · 正在打开项目…"}</p>
				)}
			</main>
		</StudioContext>
	);
}
