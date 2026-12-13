import {
	type AgentAnchor,
	type FilePath,
	type Payload,
	type RpcClient,
	type Selection,
	selectionLimit,
	type TextRange,
} from "@leaf/protocol";
import { createStore } from "zustand/vanilla";
import type { DocumentSession } from "./document.ts";

interface Card {
	sourceKey?: string;
	file?: FilePath;
	key: string;
	anchors: AgentAnchor[];
	label: string;
	summary: string;
	size: number;
	fixed: boolean;
}
type State = { cards: Card[]; error: string; busy: boolean };

function keyOf(doc: DocumentSession, from: number, to: number) {
	return JSON.stringify([doc.path, doc.version, from, to]);
}
function lines(from: number, to: number) {
	return from === to ? `第 ${from} 行` : `第 ${from}–${to} 行`;
}

export class AgentSelections {
	readonly state = createStore<State>(() => ({
		cards: [],
		error: "",
		busy: false,
	}));
	private ticket = 0;
	private timer: ReturnType<typeof setTimeout> | undefined;
	constructor(private rpc: Pick<RpcClient, "call">) {}
	cancel() {
		clearTimeout(this.timer);
		if (this.state.getState().busy) this.state.setState({ busy: false });
		return ++this.ticket;
	}
	remove(cards: Card[]) {
		this.state.setState((s) => ({
			cards: s.cards.filter((c) => !cards.includes(c)),
			error: "",
		}));
	}
	file(path: FilePath) {
		this.add({
			file: path,
			fixed: true,
			anchors: [],
			label: path,
			summary: "项目文件",
			size: path.length,
		});
	}
	changed({ removed, moved }: Payload<"fs.changed">) {
		const stale = this.state
			.getState()
			.cards.filter((c) =>
				c.file
					? removed.includes(c.file)
					: c.anchors.some((a) => removed.includes(a.path)),
			);
		if (!stale.length) return;
		this.remove(stale);
		for (const c of stale) {
			const move = moved?.find((m) => m.from === c.file);
			if (move) this.file(move.to);
		}
	}
	private add(data: Omit<Card, "key">) {
		const card = { ...data, key: JSON.stringify(data.file ?? data.anchors) };
		const cards = this.state
			.getState()
			.cards.filter((c) => c.fixed || (card.fixed && c.key !== card.key));
		if (!cards.some((c) => c.key === card.key)) cards.push(card);
		const count = cards.reduce(
			(n, c) => n + (c.file ? 1 : c.anchors.length),
			0,
		);
		const size = cards.reduce((n, c) => n + c.size, 0);
		if (count > selectionLimit.count || size > selectionLimit.length) {
			this.state.setState((s) => ({
				cards: s.cards.filter((c) => c.fixed),
				busy: false,
				error: "添加失败，文件和选区最多 8 项，共 4096 个码元。",
			}));
			return;
		}
		cards.sort((a, b) => Number(b.fixed) - Number(a.fixed));
		this.state.setState({ cards, error: "", busy: false });
	}
	pdf(items: Selection[], ticket: number, fixed = false) {
		if (ticket !== this.ticket || !items.length) return;
		const anchors = items.map((i) => i.anchor);
		this.add({
			anchors,
			fixed,
			label: items
				.map((i) => `${i.path} · ${lines(i.lineRange.from, i.lineRange.to)}`)
				.join("，"),
			summary: anchors
				.map((a) => a.quote || "整块定位")
				.join(" … ")
				.slice(0, 140),
			size: items.reduce(
				(n, i) => n + (i.anchor.quote.length || i.range.to - i.range.from),
				0,
			),
		});
	}
	editor(
		doc: DocumentSession,
		delay: number,
		pin?: DocumentSession["view"]["state"],
	) {
		const state = pin ?? doc.view.state;
		const { from, to, empty } = state.selection.main;
		if (empty || !doc.path.toLowerCase().endsWith(".tex")) return;
		const ticket = this.cancel();

		const sourceKey = keyOf(doc, from, to);
		const card = this.state
			.getState()
			.cards.find((c) => c.sourceKey === sourceKey);
		if (pin && card) return this.add({ ...card, fixed: true });
		this.state.setState({ busy: true, error: "" });
		this.timer = setTimeout(
			() => this.capture(doc, state, !!pin, ticket),
			delay,
		);
	}
	atCursor(doc: DocumentSession, english?: FilePath) {
		const ticket = this.cancel();
		const state = doc.view.state;
		const line = state.doc.lineAt(state.selection.main.head);
		const busy = !!line.text.trim() && doc.path.toLowerCase().endsWith(".tex");
		this.state.setState((s) => ({
			cards: s.cards.filter((c) => c.fixed),
			busy,
			error: "",
		}));
		if (busy) void this.capture(doc, state, false, ticket, english);
	}
	private async block(doc: DocumentSession, pos: number, english?: FilePath) {
		const contains = (r: TextRange) => r.from <= pos && pos <= r.to;
		if (english) {
			const data = await this.rpc.call("bilingual.status", { path: english });
			if (data.shadow?.version !== doc.version) return;
			return data.entries.find((e) => e.zh && contains(e.zh.range))?.zh?.range;
		}
		const { blocks } = await this.rpc.call("doc.blocks", {
			path: doc.path,
			version: doc.version,
		});
		return blocks.find((b) => contains(b.range))?.range;
	}
	private addSource(
		doc: DocumentSession,
		anchors: AgentAnchor[],
		{ from, to }: TextRange,
		fixed: boolean,
		whole: boolean,
	) {
		const source = doc.view.state.doc;
		this.add({
			anchors,
			fixed,
			sourceKey: keyOf(doc, from, to),
			label: `${whole ? "本段 · " : ""}${doc.path.replace(/^\.leaf\/zh\//, "中文 · ")} · ${lines(source.lineAt(from).number, source.lineAt(to - 1).number)}`,
			summary: source.sliceString(from, Math.min(to, from + 140)),
			size: anchors.reduce(
				(n, a) => n + a.quote.length + (a.zh?.quote.length ?? 0),
				0,
			),
		});
	}
	private async capture(
		doc: DocumentSession,
		state: DocumentSession["view"]["state"],
		fixed: boolean,
		ticket: number,
		english?: FilePath,
	) {
		const { main } = state.selection;
		const source = state.doc;
		try {
			await doc.settle();
			if (ticket !== this.ticket || doc.view.state.doc !== source) return;
			const range = main.empty
				? await this.block(doc, main.head, english)
				: main;
			if (!range || ticket !== this.ticket || doc.view.state.doc !== source)
				return;
			const { from, to } = range;
			const { anchors } = await this.rpc.call("agent.selection", {
				path: doc.path,
				version: doc.version,
				range: { from, to },
			});
			if (ticket !== this.ticket || doc.view.state.doc !== source) return;
			this.addSource(doc, anchors, range, fixed, main.empty);
		} catch (e) {
			if (ticket === this.ticket)
				this.state.setState((s) => ({
					cards: s.cards.filter((c) => c.fixed),
					error: e instanceof Error ? e.message : "选区已失效",
				}));
		} finally {
			if (ticket === this.ticket) this.state.setState({ busy: false });
		}
	}
}
