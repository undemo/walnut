import { readdirSync, readFileSync, statSync } from "node:fs";

function read(path) {
	try {
		return readFileSync(path, "utf8").trim();
	} catch (e) {
		if (["ENOENT", "ESRCH"].includes(e.code)) return "";
		throw e;
	}
}
function status(pid) {
	const stat = read(`/proc/${pid}/stat`),
		i = stat.lastIndexOf(")");
	const fields = stat.slice(i + 2).split(" ");
	if (!stat || fields[0] === "Z") return undefined;
	return {
		pid: Number(pid),
		name: stat.slice(stat.indexOf("(") + 1, i),
		group: +fields[2],
		state: fields[0],
		exiting: (Number(fields[6]) & 4) !== 0,
	};
}
function processes() {
	return readdirSync("/proc")
		.filter((p) => /^\d+$/.test(p))
		.map(status)
		.filter(Boolean);
}
function memory(proc) {
	const base = `/proc/${proc.pid}/`,
		rollup = read(`${base}smaps_rollup`);
	const field = (name) =>
		Number(new RegExp(`^${name}:\\s+(\\d+)`, "m").exec(rollup)?.[1] ?? 0);
	const after = status(proc.pid);
	return {
		...proc,
		name: after?.name ?? proc.name,
		exiting: after?.exiting ?? true,
		pss: field("Pss"),
		privateKiB: field("Private_Clean") + field("Private_Dirty"),
		wchan: read(`${base}wchan`),
	};
}
function inventory(group) {
	const owner = status(group);
	if (!owner || owner.name !== "texpresso" || owner.exiting) return;
	for (const dir of readdirSync("/dev/shm", { withFileTypes: true })) {
		if (!dir.isDirectory()) continue;
		let row;
		try {
			row = readFileSync(`/dev/shm/${dir.name}/checkpoint-pids`);
		} catch (e) {
			if (e.code === "ENOENT") continue;
			throw e;
		}
		if (row.length < 12 || row.readInt32LE(0) !== group) continue;
		const roles = new Map(),
			active = row.readInt32LE(4);
		if (active) roles.set(active, "active");
		for (let i = 0; i < row.readInt32LE(8); i++) {
			const id = row.readInt32LE(12 + 4 * i);
			roles.set(Math.abs(id), id > 0 ? "checkpoint" : "deferred");
		}
		return roles;
	}
}
function groupMetrics(group, members) {
	const before = inventory(group);
	const procs = members.map(memory);
	const roles = inventory(group);
	const workers = procs.filter((p) => p.name === "texpresso-xetex");
	const role = (p) =>
		before?.get(p.pid) === roles?.get(p.pid)
			? (roles?.get(p.pid) ?? "unlisted")
			: "transition";
	const parked = workers.filter((p) =>
		["checkpoint", "deferred"].includes(role(p)),
	);
	const sum = (entries) => entries.reduce((s, p) => s + p.privateKiB, 0);
	return {
		inventory: !!roles,
		pss: procs.reduce((s, p) => s + p.pss, 0),
		workers: workers.length,
		workerPrivateKiB: sum(workers),
		snapshots: parked.length,
		snapshotKiB: sum(parked.filter((p) => !p.exiting)),
		exitingSnapshotKiB: sum(parked.filter((p) => p.exiting)),
		workersDetail: workers.map((p) => [
			p.pid,
			p.privateKiB,
			p.wchan,
			p.exiting,
			role(p),
		]),
	};
}
const waitWord = new Int32Array(new SharedArrayBuffer(4));
function signalGroup(group, signal) {
	try {
		process.kill(-group, signal);
		return true;
	} catch (error) {
		if (error.code === "ESRCH") return false;
		throw error;
	}
}

// Linux changes private-page accounting as soon as another process forks or
// exits. Read an entire stopped group for the checkpoint-budget experiment.
function groupSample(list, group, freeze) {
	const members = list.filter((p) => p.group === group);
	if (
		!freeze ||
		members.every((p) => p.state === "T") ||
		!signalGroup(group, "SIGSTOP")
	)
		return groupMetrics(group, members);
	const start = performance.now();
	try {
		for (;;) {
			const stopped = processes().filter((p) => p.group === group);
			if (stopped.every((p) => p.state === "T" || p.exiting))
				return {
					...groupMetrics(group, stopped),
					stopMs: performance.now() - start,
				};
			if (performance.now() - start > 12)
				return {
					...groupMetrics(group, stopped),
					pendingStop: stopped
						.filter((p) => p.state !== "T" && !p.exiting)
						.map((p) => [p.pid, p.state]),
					stopMs: performance.now() - start,
				};
			signalGroup(group, "SIGSTOP");
			Atomics.wait(waitWord, 0, 0, 1);
		}
	} finally {
		signalGroup(group, "SIGCONT");
	}
}
function shmUsage(dir, seen = new Set()) {
	let total = 0;
	try {
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			const path = `${dir}/${entry.name}`;
			if (entry.isDirectory()) {
				total += shmUsage(path, seen);
				continue;
			}
			const stat = statSync(path, { throwIfNoEntry: false });
			if (stat && !seen.has(stat.ino)) {
				seen.add(stat.ino);
				total += stat.blocks * 512;
			}
		}
	} catch (e) {
		if (e.code !== "ENOENT") throw e;
	}
	return total;
}
export function sample(server, freeze, extraCommands = []) {
	const list = processes(),
		live = new Set(
			list.filter((p) => p.name.startsWith("texpresso")).map((p) => p.group),
		);
	const builds = ["tectonic", "mutool", "biber", "bibtex", ...extraCommands];
	const groups = Object.fromEntries(
		[...live].map((g) => [g, groupSample(list, g, freeze)]),
	);
	const node = list.find((p) => p.pid === server);
	const full = list.filter((p) => builds.includes(p.name)).map(memory);
	const nodeKiB = node ? memory(node).pss : 0,
		fullKiB = full.reduce((s, p) => s + p.pss, 0);
	return {
		at: Date.now(),
		nodeKiB,
		fullKiB,
		shmBytes: shmUsage("/dev/shm"),
		groups,
		commands: full.map((p) => p.name),
		totalKiB:
			nodeKiB + fullKiB + Object.values(groups).reduce((s, g) => s + g.pss, 0),
	};
}
