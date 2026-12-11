export function observeStages() {
	const stages = { pushes: [], frames: [], decodes: [], paints: [] };
	window.stages = stages;
	const original = WebSocket.prototype.send;
	WebSocket.prototype.send = function (data) {
		if (typeof data === "string" && JSON.parse(data).method === "doc.push")
			stages.pushes.push(performance.now());
		return original.call(this, data);
	};
	const Native = WebSocket;
	window.WebSocket = class extends Native {
		constructor(...args) {
			super(...args);
			this.addEventListener("message", ({ data }) => {
				const m = JSON.parse(data);
				if (m.method === "preview.frame")
					stages.frames.push({ ...m.params, at: performance.now() });
			});
		}
	};
	const decode = HTMLImageElement.prototype.decode;
	HTMLImageElement.prototype.decode = async function () {
		await decode.call(this);
		if (this.dataset.hash)
			stages.decodes.push({ hash: this.dataset.hash, at: performance.now() });
	};
	performance.setResourceTimingBufferSize(2000);
	new PerformanceObserver((list) => {
		for (const e of list.getEntries())
			if (e.identifier === "leaf-page-10")
				stages.paints.push({
					render: e.renderTime,
					composite: e.paintTime,
					present: e.presentationTime,
				});
	}).observe({ type: "element", buffered: true });
}

export function breakdown(row) {
	const paint = row.paints[0],
		input = paint.time - row.ms;
	const f = stages.frames.find(
		(f) =>
			f.revision === row.id &&
			f.stage === "live" &&
			f.pages[9]?.hash === paint.hash,
	);
	const push = stages.pushes.find((t) => t >= input);
	const response = performance
		.getEntriesByType("resource")
		.find((r) => r.startTime >= input && r.name.includes(paint.hash));
	const decode = stages.decodes.find(
		(d) => d.hash === paint.hash && d.at >= f.at,
	);
	const timing = stages.paints.find((p) => p.render === paint.time);
	return {
		input,
		push,
		frame: f.at,
		queue: f.timings.queueMs,
		engine: f.timings.engineMs,
		request: response?.startTime,
		response: response?.responseEnd,
		decode: decode?.at,
		composite: timing?.composite,
		present: paint.time,
		bytes: response?.transferSize,
	};
}
