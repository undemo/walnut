type Panel = Pick<HTMLElement, "scrollTop" | "scrollHeight" | "clientHeight">;
export type Alignment = { left: number; right: number };

function fraction(panel: Panel) {
	const extent = panel.scrollHeight - panel.clientHeight;
	if (extent <= 0) return;
	return Math.max(0, Math.min(1, panel.scrollTop / extent));
}

/** Both panes share the endpoints. A manual alignment divides the range into two linear segments. */
function project(value: number, from: number, to: number) {
	if (value === 0 || value === 1) return value;
	return value < from
		? (value * to) / from
		: to + ((value - from) * (1 - to)) / (1 - from);
}

type Link = { id: string; left: Panel; right: Panel };
export function scrollSync(
	pairs: Link[],
	locks: ReadonlySet<string>,
	anchors: Map<string, Alignment>,
) {
	const last = new Map<Panel, number>();
	for (const { left, right } of pairs)
		for (const node of [left, right]) last.set(node, node.scrollTop);

	let driver: { source: Panel; alt: boolean } | undefined;
	function refresh() {
		if (!driver) return;
		const { source, alt } = driver;
		last.set(source, source.scrollTop);
		const start = fraction(source);
		if (start === undefined) return;

		const positions = new Map([[source, start]]);
		for (const [node, value] of positions) {
			for (const { left, right, id } of pairs) {
				if (node !== left && node !== right) continue;
				const peer = node === left ? right : left;
				if (positions.has(peer)) continue;
				const extent = peer.scrollHeight - peer.clientHeight;
				if (extent <= 0) continue;
				const locked = locks.has(id);
				if (locked && alt) {
					const a = fraction(left),
						b = fraction(right);
					if (a !== undefined && b !== undefined)
						anchors.set(id, { left: a, right: b });
					continue;
				}
				if (!locked && !alt) continue;
				const anchor = anchors.get(id);
				const next = !anchor
					? value
					: node === left
						? project(value, anchor.left, anchor.right)
						: project(value, anchor.right, anchor.left);
				positions.set(peer, next);
				peer.scrollTop = next * extent;
				// A browser may round the requested position to a device pixel.
				last.set(peer, peer.scrollTop);
			}
		}
	}
	return {
		scroll(source: Panel, alt: boolean) {
			if (last.get(source) === source.scrollTop) return;
			driver = { source, alt };
			refresh();
		},
		refresh,
	};
}
