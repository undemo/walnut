import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NativePacket } from "@leaf/native";
import { filePath, type PreviewFrame } from "@leaf/protocol";
import { pino } from "pino";
import { expect, it, vi } from "vitest";
import { Workspace } from "../workspace/workspace.ts";
import type { Engines, FullResult } from "./engines.ts";
import { PreviewService } from "./preview.ts";

const diagnostic = (severity: "warning" | "error", message: string) => ({
	path: filePath.parse("main.tex"),
	line: 1,
	severity,
	message,
	raw: message,
});
const notes = (
	revision: number,
	items: PreviewFrame["diagnostics"],
): NativePacket => ({
	data: { kind: "frame", frame: { revision, pages: [], diagnostics: items } },
	images: [],
});
const packet = (revision: number, hash = "a"): NativePacket => ({
	data: {
		kind: "frame",
		frame: {
			revision,
			pages: [{ index: 1, hash: hash.repeat(32), width: 1, height: 1 }],
			diagnostics: [],
		},
	},
	images: [{ render: async () => Buffer.alloc(0), release: () => {} }],
});
function fakeEngines() {
	const poll: PromiseWithResolvers<NativePacket>[] = [];
	const builds: PromiseWithResolvers<FullResult>[] = [];
	const session = {
		submit: vi.fn(async () => {}),
		next: vi.fn(() => {
			const p = Promise.withResolvers<NativePacket>();
			poll.push(p);
			return p.promise;
		}),
		candidate: vi.fn(async (id: number, _dpi: number) => ({
			compile: async () => packet(id),
			close: async () => {},
		})),
		promote: vi.fn(),
		restart: vi.fn(async () => {}),
		stop: vi.fn(async () => {}),
	};
	const build: Engines["build"] = vi.fn(() => {
		const p = Promise.withResolvers<FullResult>();
		builds.push(p);
		return p.promise;
	});

	return { session, build, builds, poll };
}
function fixture() {
	const root = mkdtempSync(join(tmpdir(), "leaf-schedule-"));
	writeFileSync(join(root, "main.tex"), "a");
	const ws = new Workspace(root),
		frames: PreviewFrame[] = [];
	const { session, build, builds, poll } = fakeEngines();
	const open = vi.fn(async () => session);
	const service = new PreviewService(
		ws,
		{ open, build },
		pino({ enabled: false }),
		(f) => frames.push(f),
		15,
	);
	function edit() {
		ws.apply("user", {
			path: filePath.parse("main.tex"),
			version: 0,
			updates: [{ clientID: "fake", changes: [1, [0, "b"]] }],
		});
	}
	function close() {
		service.close();
		ws.close();
		rmSync(root, { recursive: true });
	}
	return { session, service, poll, builds, build, open, frames, edit, close };
}
it("drops a late live page and an obsolete compiler result and only promotes the latest revision", async () => {
	const f = fixture();
	try {
		await vi.waitFor(() => expect(f.builds.length).toBe(1));
		const token = vi.mocked(f.build).mock.calls[0]?.[4];
		if (!token) throw Error("Expected compiler token");
		const cancelled = vi.spyOn(token, "cancel");
		f.edit();
		expect(cancelled).toHaveBeenCalledOnce();
		f.poll[0]?.resolve(packet(1));
		f.builds[0]?.resolve({ frame: () => packet(1), stats: {} });
		await vi.waitFor(() => expect(f.poll.length).toBe(2));
		f.poll[1]?.resolve(packet(2));
		await vi.waitFor(() => expect(f.builds.length).toBe(2));
		const warning = diagnostic("warning", "Unresolved reference");
		f.builds[1]?.resolve({ frame: () => notes(2, [warning]), stats: {} });
		await vi.waitFor(() => expect(f.service.current?.stage).toBe("converged"));
		expect(f.frames.map((v) => [v.revision, v.stage])).toEqual([
			[2, "live"],
			[2, "converged"],
		]);
		expect(f.session.promote).toHaveBeenCalledTimes(1);
		expect(f.service.current?.diagnostics).toEqual([warning]);
	} finally {
		f.close();
	}
});
it("supersedes a normal build already running when the same revision loses Live", async () => {
	const f = fixture();
	try {
		await vi.waitFor(() => expect(f.builds.length).toBe(1));
		f.poll[0]?.resolve({
			data: { kind: "fault", revision: 1, message: "EOF" },
			images: [],
		});
		await vi.waitFor(() => expect(f.builds.length).toBe(2));
		f.builds[0]?.resolve({ frame: () => packet(1), stats: {} });
		f.builds[1]?.resolve({ frame: () => packet(1, "b"), stats: {} });
		await vi.waitFor(() =>
			expect(f.service.current?.pages[0]?.hash).toBe("b".repeat(32)),
		);
		f.poll[1]?.resolve(packet(1));
		expect(f.frames.map((v) => v.stage)).toEqual(["converged"]);
		expect(f.session.promote).not.toHaveBeenCalled();
	} finally {
		f.close();
	}
});
it("opens the first live session at the requested density without a candidate rebuild", async () => {
	const f = fixture();
	try {
		f.service.setScale(Symbol(), 2);
		await vi.waitFor(() => expect(f.poll.length).toBe(1));
		expect(f.open).toHaveBeenCalledWith(expect.any(String), 144);
		f.poll[0]?.resolve(packet(2));
		await vi.waitFor(() => expect(f.service.current?.revision).toBe(2));
		expect(f.session.candidate).not.toHaveBeenCalled();
	} finally {
		f.close();
	}
});
it("rebuilds at the maximum connected density on connect and disconnect without clearing displayed pages", async () => {
	const f = fixture(),
		a = Symbol(),
		b = Symbol();
	try {
		await vi.waitFor(() => expect(f.poll.length).toBe(1));
		f.poll[0]?.resolve(packet(1));
		await vi.waitFor(() => expect(f.frames.length).toBe(1));
		f.service.setScale(a, 2);
		f.service.setScale(b, 3);
		expect(f.service.current?.pages).toHaveLength(1);
		await vi.waitFor(() => expect(f.poll.length).toBe(2));
		f.poll[1]?.resolve(packet(3));
		await vi.waitFor(() => expect(f.service.current?.revision).toBe(3));
		expect(f.session.candidate).toHaveBeenCalledWith(3, 216, undefined);
		f.service.setScale(b, undefined);
		await vi.waitFor(() => expect(f.poll.length).toBe(3));
		f.poll[2]?.resolve(packet(4));
		await vi.waitFor(() => expect(f.service.current?.revision).toBe(4));
		expect(f.session.candidate).toHaveBeenCalledWith(4, 144, undefined);
		f.service.setScale(a, undefined);
		await Promise.resolve();
		expect(f.poll).toHaveLength(3);
		expect(f.frames.every((frame) => frame.pages.length === 1)).toBe(true);
	} finally {
		f.close();
	}
});

it("uses only FullBuild in debug mode and resumes Live with edits accumulated meanwhile", async () => {
	const f = fixture();
	try {
		await vi.waitFor(() => expect(f.poll.length).toBe(1));
		f.service.setEngine("full");
		f.poll[0]?.resolve(packet(1));
		f.edit();
		await vi.waitFor(() =>
			expect(f.build).toHaveBeenCalledWith(
				expect.any(String),
				3,
				72,
				true,
				expect.anything(),
			),
		);
		expect(f.session.stop).toHaveBeenCalledTimes(1);
		f.builds.at(-1)?.resolve({ frame: () => packet(3, "b"), stats: {} });
		await vi.waitFor(() => expect(f.service.current?.stage).toBe("converged"));
		expect(f.frames.map((v) => v.revision)).toEqual([3]);
		f.service.setEngine("live");
		await vi.waitFor(() => expect(f.poll.length).toBe(2));
		expect(f.session.submit).toHaveBeenLastCalledWith(
			4,
			[{ path: "main.tex", text: "ab" }],
			[],
			0,
		);
		f.poll[1]?.resolve(packet(4));
		await vi.waitFor(() => expect(f.service.current?.stage).toBe("live"));
	} finally {
		f.close();
	}
});
it("seals the displayed table when a source error arrives during a density transition", async () => {
	const f = fixture();
	try {
		await vi.waitFor(() => expect(f.poll.length).toBe(1));
		f.poll[0]?.resolve(packet(1));
		await vi.waitFor(() => expect(f.service.current?.revision).toBe(1));
		f.service.setScale(Symbol(), 2);
		await vi.waitFor(() => expect(f.poll.length).toBe(2));
		const error = diagnostic("error", "Missing closing brace");
		f.poll[1]?.resolve(notes(2, [error]));
		await vi.waitFor(() =>
			expect(f.service.current?.diagnostics).toEqual([error]),
		);
		expect(f.session.candidate).not.toHaveBeenCalled();
		await vi.waitFor(() =>
			expect(f.build).toHaveBeenCalledWith(
				expect.any(String),
				2,
				144,
				false,
				expect.anything(),
			),
		);
		const readPdf = vi.fn(async () => Buffer.from("retained"));
		f.builds
			.at(-1)
			?.resolve({ frame: () => packet(2, "b"), stats: {}, readPdf });
		await vi.waitFor(() => expect(f.service.current?.stage).toBe("converged"));
		expect(f.service.current?.diagnostics).toEqual([error]);
		expect(f.service.pdf(2)).toBeUndefined();
		expect(readPdf).not.toHaveBeenCalled();
		expect(f.service.current?.pages[0]?.hash).toBe("a".repeat(32));
	} finally {
		f.close();
	}
});

it("uses the successful PDF if only the candidate reports a missing file", async () => {
	const f = fixture();
	try {
		await vi.waitFor(() => expect(f.poll.length).toBe(1));
		const error = diagnostic(
			"error",
			"! LaTeX Error: File 'booktabs.sty' not found.",
		);
		f.session.candidate.mockImplementationOnce(async (id) => ({
			compile: async () => notes(id, [error]),
			close: async () => {},
		}));
		f.poll[0]?.resolve(packet(1));
		await vi.waitFor(() => expect(f.builds.length).toBe(1));
		f.builds[0]?.resolve({
			frame: () => notes(1, []),
			inputs: ["article.cls"],
			stats: {},
		});
		await vi.waitFor(() => expect(f.builds.length).toBe(2));
		const readPdf = async () => Buffer.from("original");
		f.builds[1]?.resolve({
			frame: () => packet(1),
			inputs: ["article.cls"],
			stats: {},
			readPdf,
		});
		await vi.waitFor(() => expect(f.service.current?.stage).toBe("converged"));
		expect(f.session.promote).not.toHaveBeenCalled();
		expect(f.frames.flatMap((frame) => frame.diagnostics)).toEqual([]);
		expect(await f.service.pdf(1)).toEqual(await readPdf());
	} finally {
		f.close();
	}
});
