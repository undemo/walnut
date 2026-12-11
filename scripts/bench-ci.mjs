import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";

const profile = process.argv[2] ?? "normal";
const baselines = {
	normal: {
		current: [11.459, 15.935],
		typing: [15.629, 20.01],
		cross: [28.919, 30.835],
	},
	lowend: {
		current: [11.316, 14.017],
		typing: [15.778, 20.983],
		cross: [29.619, 38.935],
	},
};
assert.ok(Object.hasOwn(baselines, profile));
const dir = join("out/p2/bench", profile);
mkdirSync(dir, { recursive: true });
const root = mkdtempSync("/tmp/leaf-ci-"),
	project = join(root, "zh-thesis");
const q = (values, p) =>
	values.toSorted((a, b) => a - b)[Math.ceil(values.length * p) - 1];
function run(name, i) {
	const script = name === "cross" ? "page10-cross-insert" : "page10";
	const args = ["live2", project, `fixtures/edits/${script}.jsonl`];
	if (name === "typing") args.push("--burst");
	const raw = execFileSync("/build/release/leaf-bench", args, {
		encoding: "utf8",
		maxBuffer: 16 << 20,
	});
	writeFileSync(join(dir, `${name}-${i}.log`), raw);
	const summary = raw
		.trim()
		.split("\n")
		.findLast((l) => l.includes("visible_p95_ms="));
	const fields = Object.fromEntries(
		summary
			.split(" ")
			.map((kv) => kv.split("="))
			.map(([k, v]) => [k, Number(v)]),
	);
	if (name === "typing") assert.equal(fields.delivered, 30);
	const pairs = [...raw.matchAll(/^sample=.*? pair_ms=([\d.]+)/gm)].map((m) =>
		Number(m[1]),
	);
	if (name === "cross") assert.equal(pairs.length, 20);
	const values =
		name === "cross"
			? [q(pairs, 0.5), q(pairs, 0.95)]
			: [fields.visible_p50_ms, fields.visible_p95_ms];
	assert.ok(values.every(Number.isFinite));
	return {
		values,
		whole: name === "current" ? [fields.p50_ms, fields.p95_ms] : undefined,
	};
}
const read = (path) => readFileSync(path, "utf8").trim();
const environment = {
	profile,
	cpus: read("/sys/fs/cgroup/cpuset.cpus.effective"),
	quota: read("/sys/fs/cgroup/cpu.max"),
	memory: read("/sys/fs/cgroup/memory.max"),
	startLoad: read("/proc/loadavg"),
};
const results = {};
try {
	cpSync("fixtures/zh-thesis", project, { recursive: true });
	for (const [name, baseline] of Object.entries(baselines[profile])) {
		const rounds = Array.from({ length: 5 }, (_, i) => run(name, i + 1));
		const measured = [0, 1].map((i) =>
			q(
				rounds.map((r) => r.values[i]),
				0.5,
			),
		);
		const ratios = measured.map((value, i) => value / baseline[i]);
		results[name] = {
			baseline,
			measured,
			ratios,
			passed: ratios.every((r) => r <= 1.2),
			rounds,
		};
		console.log(name, JSON.stringify(results[name]));
	}
} finally {
	rmSync(root, { recursive: true, force: true });
	writeFileSync(
		join(dir, "summary.json"),
		JSON.stringify(
			{ environment, endLoad: read("/proc/loadavg"), results },
			null,
			2,
		),
	);
}
if (Object.values(results).some((row) => !row.passed))
	throw Error("leaf-bench 超过 P0b 同档基线的 120%");
