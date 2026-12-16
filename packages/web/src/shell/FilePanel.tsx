import type { FilePath, Session } from "@leaf/protocol";
import {
	type DockviewApi,
	type IDockviewPanel,
	type IDockviewPanelProps,
	positionToDirection,
} from "dockview-react";
import { useEffect, useState } from "react";
import { useStore } from "zustand";
import type { DocumentSession } from "../document.ts";
import { Editor } from "../editor/Editor.tsx";
import { previewFormat } from "../file-actions.ts";
import type { WorkspaceView } from "../store.ts";
import { useStudio } from "./workspace.ts";

export function bindFiles(api: DockviewApi, ws: WorkspaceView) {
	const pathOf = (panel?: IDockviewPanel) =>
		panel?.id === "source" ? ws.mainFile : panel?.params?.path;
	const open = (
		path: FilePath,
		referencePanel?: string,
		direction: ReturnType<typeof positionToDirection> = "within",
	) => {
		const target = api.getPanel(referencePanel ?? "source");
		const prior =
			direction === "within" &&
			api.panels.find(
				(p) =>
					pathOf(p) === path && (!referencePanel || p.group === target?.group),
			);
		if (prior) {
			prior.api.setActive();
			return;
		}
		api.addPanel({
			id: `file-${crypto.randomUUID()}`,
			component: "file",
			params: { path },
			title: path,
			position: target
				? { referencePanel: target.id, direction }
				: { direction: "right" },
		});
	};
	ws.activateSource = open;
	ws.openChatImage = (sessionId, image, title) => {
		const id = `attachment-${image}`;
		const existing = api.getPanel(id);
		if (existing) existing.api.setActive();
		else
			api.addPanel({
				id,
				title,
				component: "attachment",
				params: { sessionId, image },
				position: { referencePanel: "source", direction: "within" },
			});
		ws.agent.show(false);
	};
	const focus = api.onDidActivePanelChange(({ panel }) => {
		const path = pathOf(panel);
		if (
			!path ||
			!ws.store.getState().files.some((f) => f.editable && f.path === path)
		)
			return;
		void ws
			.session(path)
			.then((doc) => {
				if (api.activePanel === panel) ws.activate(doc, false);
			})
			.catch(ws.fault);
	});
	const drag = api.onUnhandledDragOver((e) => {
		if (
			e.nativeEvent instanceof DragEvent &&
			e.nativeEvent.dataTransfer?.types.includes(previewFormat)
		)
			e.accept();
	});
	const drop = api.onDidDrop((e) => {
		if (!(e.nativeEvent instanceof DragEvent)) return;
		const name = e.nativeEvent.dataTransfer?.getData(previewFormat);
		const file = ws.store.getState().files.find((f) => f.path === name);
		if (file && (file.editable || file.preview))
			open(
				file.path,
				e.group?.activePanel?.id,
				positionToDirection(e.position),
			);
	});
	const close = ws.store.subscribe((s, old) => {
		if (s.files === old.files) return;
		for (const p of api.panels) {
			if (
				p.id.startsWith("file-") &&
				!s.files.some((f) => f.path === pathOf(p))
			)
				p.api.close();
		}
	});
	return () => {
		focus.dispose();
		drag.dispose();
		drop.dispose();
		close();
	};
}

export function ChatImage({
	params,
	api,
}: IDockviewPanelProps<{ sessionId: Session["id"]; image: string }>) {
	const { ws } = useStudio();
	const [url, set] = useState<string>();
	const { image: id, sessionId } = params;
	useEffect(() => {
		const controller = new AbortController();
		void ws.rpc
			.call("agent.getImage", { sessionId, id }, controller.signal)
			.then(({ data }) => set(`data:image/jpeg;base64,${data}`))
			.catch((error) => {
				if (!controller.signal.aborted) ws.fault(error);
			});
		return () => controller.abort();
	}, [ws, id, sessionId]);
	return (
		<div className="file-preview">
			{url && <img src={url} alt={api.title} />}
		</div>
	);
}
function Media({ path, pdf }: { path: FilePath; pdf: boolean }) {
	const { ws } = useStudio();
	const [pages, set] = useState(1);
	const url = ws.rpc.fileUrl(path, pdf);
	useEffect(() => {
		if (!pdf) return;
		const abort = new AbortController();
		void fetch(`${url}&count=1`, { signal: abort.signal })
			.then((r) => r.json())
			.then((data) => set(data.pages))
			.catch((e) => {
				if (!abort.signal.aborted) ws.fault(e);
			});
		return () => abort.abort();
	}, [pdf, url, ws]);
	return (
		<div className="file-preview" data-path={path}>
			{Array.from({ length: pages }, (_, i) => (
				<img
					key={pdf ? url + i : url}
					loading="lazy"
					src={pdf ? `${url}&page=${i + 1}` : url}
					alt={pdf ? `${path} · ${i + 1}` : path}
				/>
			))}
		</div>
	);
}

export function FilePanel({
	params,
}: IDockviewPanelProps<{ path?: FilePath }>) {
	const { ws } = useStudio();
	const path = params.path ?? ws.mainFile;
	const file = useStore(ws.store, (s) => s.files.find((f) => f.path === path));
	const [doc, set] = useState<DocumentSession>();
	useEffect(() => {
		if (!file?.editable) return;
		let cancelled = false;
		void ws
			.session(file.path)
			.then((d) => {
				if (!cancelled) set(d);
			})
			.catch(ws.fault);
		return () => {
			cancelled = true;
		};
	}, [file, ws]);
	if (file?.preview)
		return <Media path={file.path} pdf={file.preview === "pdf"} />;
	return doc ? <Editor source={doc} /> : null;
}
