import { readFileSync } from "node:fs";

const ranges = readFileSync("/sys/fs/cgroup/cpuset.cpus.effective", "utf8")
	.trim()
	.split(",");
const cpus = ranges.flatMap((range) => {
	const [first, last = first] = range.split("-").map(Number);
	return Array.from({ length: last - first + 1 }, (_, i) => first + i);
});
if (cpus.length < 4) throw Error("分核测量至少需要四个可用 CPU");
const browser = cpus.slice(2, 4);
const preview =
	process.argv[2] === "lowend"
		? cpus.slice(0, 2)
		: cpus.filter((c) => !browser.includes(c));
console.log(preview.join(","));
console.log(browser.join(","));
