import assert from "node:assert/strict";
import { desktop, screenshot } from "./session.mjs";

/** Verify actual layout bounds and the resolution of the decoded PNG. */
export async function checkNarrowPreview(page) {
	await page.setViewportSize({ width: 600, height: 850 });
	await page.waitForFunction(
		() =>
			document.querySelector(".pages").getBoundingClientRect().right <=
			innerWidth,
	);
	const layout = await page.evaluate(dimensions);
	assert.equal(layout.documentWidth, layout.viewport);
	assert.ok(
		layout.imageLeft >= layout.panelLeft &&
			layout.imageRight <= layout.panelRight &&
			layout.panelRight <= layout.viewport,
	);
	assert.ok(Math.abs(layout.sourceWidth - layout.pdfWidth * 2) <= 1);
	assert.ok(
		Math.abs(
			layout.height - (layout.width * layout.sourceHeight) / layout.sourceWidth,
		) < 1,
	);
	await screenshot(page, "01-narrow");
	await page.setViewportSize(desktop);
	return layout;
}

function dimensions() {
	const image = document.querySelectorAll(".sheet img[data-page]")[0],
		preview = document.querySelector(".pages");
	const bounds = image.getBoundingClientRect(),
		panel = preview.getBoundingClientRect();
	return {
		viewport: innerWidth,
		documentWidth: document.documentElement.scrollWidth,
		panelRight: panel.right,
		imageLeft: bounds.left,
		imageRight: bounds.right,
		panelLeft: panel.left,
		width: bounds.width,
		height: bounds.height,
		sourceWidth: image.naturalWidth,
		sourceHeight: image.naturalHeight,
		pdfWidth: Number(image.getAttribute("width")),
		dpr: devicePixelRatio,
	};
}
