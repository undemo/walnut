import { type BlockId, blockId } from "@leaf/protocol";
import {
	createContext,
	type ReactNode,
	useContext,
	useEffect,
	useState,
} from "react";
import { useStore } from "zustand";
import type { WorkspaceView } from "./store.ts";

export const ProjectContext = createContext<WorkspaceView | null>(null);
const lost = "引用目标不存在或已失效";
type Link = { ws: WorkspaceView; children: ReactNode };
function BlockLink({ ws, id, children }: Link & { id: BlockId }) {
	const [valid, set] = useState(false);
	useEffect(() => {
		const abort = new AbortController();
		void ws.rpc
			.call("agent.locateBlock", { id }, abort.signal)
			.then((loc) => set(!!loc))
			.catch(() => {
				if (!abort.signal.aborted) set(false);
			});
		return () => abort.abort();
	}, [ws, id]);
	async function jump() {
		try {
			await ws.settle();
			const loc = await ws.rpc.call("agent.locateBlock", { id });
			if (!loc) return set(false);
			ws.locations.show(loc, true);
		} catch {
			set(false);
		}
	}
	return valid ? (
		<button type="button" className="reference" onClick={jump}>
			{children}
		</button>
	) : (
		<span title={lost}>{children}</span>
	);
}

function FileLink({
	ws,
	path,
	children,
	code,
}: Link & { path: string; code: boolean }) {
	const file = useStore(ws.store, (s) => s.files.find((f) => f.path === path));
	if (!file)
		return (
			<span title={code && !/[./]/.test(path) ? undefined : lost}>
				{children}
			</span>
		);
	if (file.editable)
		return (
			<button
				className="reference"
				type="button"
				onClick={() => ws.open(file.path)}
			>
				{children}
			</button>
		);
	const url = new URL("/file", ws.rpc.address);
	url.search = ws.rpc.address.search;
	url.searchParams.set("path", file.path);
	return (
		<a href={url.href} target="_blank" rel="noopener noreferrer">
			{children}
		</a>
	);
}

export function referenceBlock(href: string): BlockId | undefined {
	let last: BlockId | undefined;
	for (const [candidate] of href.matchAll(/b_[A-Za-z0-9]+/g)) {
		const id = blockId.safeParse(candidate).data;
		if (id) last = id;
	}
	return last;
}

export function Reference({
	href,
	children,
	code = false,
}: {
	href: string;
	children: ReactNode;
	code?: boolean;
}) {
	const ws = useContext(ProjectContext);
	const id = !code && referenceBlock(href);
	if (ws && id)
		return (
			<BlockLink key={id} ws={ws} id={id}>
				{children}
			</BlockLink>
		);
	if (!code && /^https?:\/\//i.test(href) && URL.canParse(href))
		return (
			<a href={href} target="_blank" rel="noopener noreferrer">
				{children}
			</a>
		);
	if (ws && (code || href.startsWith("leaf:file/")))
		return (
			<FileLink
				ws={ws}
				path={code ? href : href.slice("leaf:file/".length)}
				code={code}
			>
				{children}
			</FileLink>
		);
	return <span title={code ? undefined : lost}>{children}</span>;
}
