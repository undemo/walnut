import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";

export async function terminalFrames(dir) {
	const groups = [];
	for (const name of await readdir(dir)) {
		let serial = 1,
			count = 0,
			incremental = 0;
		const empty = [];
		const lines = (await readFile(join(dir, name), "utf8")).split("\n");
		for (const line of lines) {
			if (line.startsWith('["leaf-command",')) serial = JSON.parse(line)[2];
			if (line.startsWith('["leaf-frame",')) {
				count++;
				if (serial > 1) incremental++;
				if (JSON.parse(line)[2] === 0) empty.push(serial);
			}
		}
		const pid = Number(name.split(".")[0]);
		groups.push({ pid, count, incremental, empty });
	}
	return groups;
}
