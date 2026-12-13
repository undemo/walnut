import assert from "node:assert/strict";
import {
	hashes,
	revision,
	selectFile,
	setText,
	settle,
	visible,
} from "./browser.mjs";
import { chapter, screenshot } from "./session.mjs";

const formulaSource = String.raw`公式 $E=mc^2$，\(a+b\)。
\begin{equation}
x^2+y^2=z^2
\end{equation}
自定义 $\leafonly$。
`;
export async function formulas(page) {
	await selectFile(page, "formulas.tex");
	const id = (await revision(page)) + 1;
	await page.keyboard.insertText(formulaSource);
	await page.keyboard.press("Control+Home");
	const widgets = page.locator(".math-preview");
	await widgets.nth(2).waitFor();
	const texts = await widgets.locator("annotation").allTextContents();
	assert.deepEqual(
		texts.map((t) => t.trim()),
		["E=mc^2", "a+b", "x^2+y^2=z^2"],
	);
	assert.ok(
		(await page.locator(".cm-content").innerText()).includes(
			String.raw`$\leafonly$`,
		),
	);
	await screenshot(page, "05-formulas");
	await widgets.first().click();
	await page.waitForFunction(() =>
		document.querySelector(".cm-content").innerText.includes("$E=mc^2$"),
	);
	await screenshot(page, "05-source");
	await page.keyboard.press("Control+Home");
	await widgets.nth(2).waitFor();
	await settle(page, id);
	return texts;
}
function retained(frames, base, name) {
	const first = frames.findIndex((f) =>
		f.diagnostics.some((d) => d.severity === "error"),
	);
	assert.ok(first > 0);
	const held = [...base];
	const published = new Set();
	for (const frame of frames.slice(0, first)) {
		for (const p of frame.pages) {
			if (held[p.index - 1] !== p.hash) published.add(p.index);
			held[p.index - 1] = p.hash;
		}
	}
	for (const f of frames.slice(first))
		assert.deepEqual(
			f.pages.map((p) => p.hash),
			held,
		);
	assert.notEqual(held[9], base[9]);
	if (name === "fraction") assert.equal(held.at(-1), base.at(-1));
	return { held, first, published: [...published] };
}
async function recover(page, { held, name, source, base, rev }) {
	await page.waitForFunction(
		(h) =>
			[...document.querySelectorAll(".sheet img[data-page]")].every(
				(img, i) => img.dataset.hash === h[i],
			),
		held,
	);
	await screenshot(page, `06-${name}`);
	await setText(page, source);
	await page
		.locator("footer details.error > summary")
		.first()
		.waitFor({ state: "detached" });
	await settle(page, rev + 2);
	await page.waitForFunction(
		(h) =>
			[...document.querySelectorAll(".sheet img[data-page]")].every(
				(img, i) => img.dataset.hash === h[i],
			),
		base,
	);
}
export async function syntaxError(page, source, fragment, name) {
	await selectFile(page, chapter);
	await visible(page, 10);
	const base = await hashes(page),
		rev = await revision(page);
	const replacement = source.replace(
		/(H22cA[^\n]*?)值得调整仪器/,
		"$1需要调整仪器",
	);
	assert.notEqual(replacement, source);
	await setText(page, `${replacement}\n${fragment}`);
	await page.locator("footer details.error > summary").first().waitFor();
	await settle(page, rev + 1);
	const frames = await page.evaluate(
		(id) => trace.frames.filter((f) => f.revision === id),
		rev + 1,
	);
	const { held, first, published } = retained(frames, base, name);
	assert.equal(
		Number(
			(await page.locator("footer details.error > summary").innerText()).match(
				/\d+/,
			)[0],
		),
		await page.locator("footer details.error .drawer button").count(),
	);
	await recover(page, { held, name, source, base, rev });
	return {
		fragment,
		diagnostics: frames[first].diagnostics,
		published,
		stages: frames.slice(first).map((f) => f.stage),
		restored: true,
	};
}
const citation = String.raw`\cite{leafnew}`;
function citedText(source, expression, word = "Probe") {
	return source
		.replace(
			String.raw`\begin{thebibliography}`,
			String.raw`\noindent ` +
				word +
				"~" +
				expression +
				".\n" +
				String.raw`\begin{thebibliography}`,
		)
		.replace(
			String.raw`\end{thebibliography}`,
			String.raw`\bibitem{leafnew} Second reference.` +
				"\n" +
				String.raw`\end{thebibliography}`,
		);
}
async function pageHash(page, source, id, stage) {
	await setText(page, source);
	const frame = await page.waitForFunction(
		({ id, stage }) =>
			trace.frames.find(
				(f) =>
					f.revision === id &&
					f.stage === stage &&
					f.pages[19]?.hash !==
						trace.frames.findLast((o) => o.revision < id)?.pages[19]?.hash,
			),
		{ id, stage },
		{ polling: 5 },
	);
	const hash = (await frame.jsonValue()).pages[19].hash;
	await page.waitForFunction(
		(h) =>
			document.querySelectorAll(".sheet img[data-page]")[19]?.dataset.hash ===
			h,
		hash,
		{ polling: 5 },
	);
	return hash;
}
async function verifyLabels(page, source, rev, unknown, numbered, subsequent) {
	const force = (n) =>
		String.raw`{\expandafter` +
		(n
			? String.raw`\def\csname b@leafnew\endcsname{2}`
			: String.raw`\let\csname b@leafnew\endcsname\relax`) +
		citation +
		"}";
	for (const [i, oracle] of [
		[0, unknown],
		[1, numbered],
		[2, subsequent],
	]) {
		await setText(
			page,
			citedText(source, force(i > 0), i === 2 ? "ProbeX" : "Probe"),
		);
		assert.equal((await settle(page, rev + 3 + i)).pages[19].hash, oracle);
	}
}
function unchanged(final, initial, network, from) {
	assert.deepEqual(
		final.pages.slice(0, 19).map((p) => p.hash),
		initial.slice(0, -1),
	);
	assert.equal(
		network.images
			.slice(from)
			.filter((r) => initial.slice(0, -1).some((h) => r.path.includes(h)))
			.length,
		0,
	);
}
export async function citations(page, source, network) {
	await selectFile(page, "main.tex");
	await visible(page, 20);
	const initial = await hashes(page),
		from = network.images.length,
		rev = await revision(page);
	const cited = citedText(source, citation);
	const unknown = await pageHash(page, cited, rev + 1, "live");
	await screenshot(page, "04-cite-unknown");
	const final = await settle(page, rev + 1),
		numbered = final.pages[19].hash;
	assert.notEqual(unknown, numbered);
	await page.waitForFunction(
		(h) =>
			document.querySelectorAll(".sheet img[data-page]")[19].dataset.hash === h,
		numbered,
	);
	await screenshot(page, "04-cite-number");
	const subsequent = await pageHash(
		page,
		citedText(source, citation, "ProbeX"),
		rev + 2,
		"live",
	);
	assert.equal((await settle(page, rev + 2)).pages[19].hash, subsequent);
	await verifyLabels(page, source, rev, unknown, numbered, subsequent);
	unchanged(final, initial, network, from);
	await setText(page, source);
	await settle(page, rev + 6);
	return {
		unknown,
		numbered,
		subsequent,
		verifiedWithExplicitLabels: true,
		unrelatedRequests: 0,
	};
}
