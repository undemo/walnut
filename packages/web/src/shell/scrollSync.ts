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

export type Paragraphs = {
	original: Panel;
	offset(source: Panel, click?: number): number | undefined;
};
type Link = { id: string; left: Panel; right: Panel; paragraphs?: Paragraphs };
export function isLocked(link: Link, toggles: ReadonlySet<string>) {
	return !!link.paragraphs !== toggles.has(link.id);
}

export function scrollSync(
	pairs: Link[],
	toggles: ReadonlySet<string>,
	anchors: Map<string, Alignment>,
) {
	const last = new Map<Panel, number>();
	const paired = new Set<Panel>();
	let driver:
		| { source: Panel; inverted: boolean; click?: number | undefined }
		| undefined;
	for (const pair of pairs) {
		for (const node of [pair.left, pair.right]) {
			last.set(node, node.scrollTop);
			if (pair.paragraphs) paired.add(node);
		}
		if (pair.paragraphs && isLocked(pair, toggles))
			driver = { source: pair.paragraphs.original, inverted: false };
	}

	function refresh() {
		if (!driver) return;
		const { source, inverted, click } = driver;
		last.set(source, source.scrollTop);
		const start = fraction(source);
		if (start === undefined && click === undefined) return;
		const positions = new Map([[source, start ?? 0]]);
		for (const [node, value] of positions) {
			for (const pair of pairs) {
				const { left, right, id, paragraphs } = pair;
				if (node !== left && node !== right) continue;
				const peer = node === left ? right : left;
				if (positions.has(peer)) continue;
				const extent = peer.scrollHeight - peer.clientHeight;
				if (extent <= 0) continue;
				const locked = isLocked(pair, toggles);
				if (locked === inverted) {
					if (locked && !paragraphs) {
						const a = fraction(left),
							b = fraction(right);
						if (a !== undefined && b !== undefined)
							anchors.set(id, { left: a, right: b });
					}
					continue;
				}
				let next = value;
				if (paragraphs) {
					const y = paragraphs.offset(node, click);
					if (y === undefined) continue;
					next = Math.max(0, Math.min(1, y / extent));
				} else {
					const anchor = anchors.get(id);
					if (anchor)
						next =
							node === left
								? project(value, anchor.left, anchor.right)
								: project(value, anchor.right, anchor.left);
				}
				positions.set(peer, next);
				if (!paragraphs || Math.abs(peer.scrollTop - next * extent) > 0.5)
					peer.scrollTop = next * extent;
				// A browser may round the requested position to a device pixel.
				last.set(peer, peer.scrollTop);
			}
		}
	}
	return {
		// CodeMirror can adjust a follower's scrollTop while measuring wrapped lines.
		// Only input in that pane can make it the driver of a bilingual pair.
		intent(source: Panel, inverted: boolean, click?: number) {
			if (!paired.has(source)) return;
			driver = { source, inverted, click };
			if (click !== undefined) refresh();
		},
		scroll(source: Panel, inverted: boolean) {
			if (last.get(source) === source.scrollTop) return;
			if (paired.has(source) && driver && driver.source !== source) return;
			driver = { source, inverted };
			refresh();
		},
		refresh,
	};
}
