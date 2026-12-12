import type { Selection } from "@leaf/protocol";
import { useStore } from "zustand";
import type { WorkspaceView } from "./store.ts";

const blockOnlyConfidence = 1 / 2;

function Entry({
	w,
	item,
	index,
}: {
	w: WorkspaceView;
	item: Selection;
	index: number;
}) {
	return (
		<article data-block={item.anchor.blockId}>
			<div>
				<button type="button" onClick={() => w.locations.show(item)}>
					{item.path} · {item.lineRange.from}–{item.lineRange.to} 行
				</button>
				<button
					type="button"
					aria-label={`保存锚点 ${index + 1}`}
					onClick={() => w.locations.save(item)}
				>
					保存
				</button>
			</div>
			<code>{item.anchor.blockId}</code>
			<small>
				{item.confidence === blockOnlyConfidence ? "低置信度" : "置信度"}{" "}
				{Math.round(item.confidence * 100)}%
			</small>
			<blockquote>{item.anchor.quote || "整块定位"}</blockquote>
		</article>
	);
}
export function Inspector({ workspace: w }: { workspace: WorkspaceView }) {
	const { items, saved, snapshot, message } = useStore(w.locations.state);
	if (!items.length && !saved && !message) return null;
	return (
		<aside className="inspector" aria-label="锚点检查器">
			{message && <output>{message}</output>}
			{(items.length > 0 || saved) && (
				<div className="actions">
					<h3>锚点检查器</h3>
				</div>
			)}
			{items.map((item, index) => (
				<Entry key={item.anchor.blockId} w={w} item={item} index={index} />
			))}
			{snapshot && (
				<a href={w.rpc.snapshotUrl(snapshot)} target="_blank" rel="noreferrer">
					打开框选截图
				</a>
			)}
			{saved && (
				<div className="saved">
					<span>已存 · {saved.anchor.quote || saved.path}</span>
					<button type="button" onClick={() => w.locations.resolve()}>
						重新解析
					</button>
				</div>
			)}
		</aside>
	);
}
