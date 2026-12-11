"""Write one CSV row per verified leaf-bench log."""
import csv
import json
import math
from pathlib import Path
import re
import sys

from stages import stages


def percentile(values, percent):
    rank = math.ceil(len(values) * percent / 100)
    return sorted(values)[rank - 1]


def value(line, key):
    match = re.search(rf"(?:^| ){key}=([0-9.]+)(?: |$)", line)
    return float(match[1]) if match else None


def collect(path):
    round_num, mode, fixture, edit, dpi, kind, _ = path.name.split(".")
    lines = path.read_text().splitlines()
    checks = [line for line in lines if line.startswith("verify ")]
    assert len(checks) == 2 and all(line.endswith(" ok") for line in checks), path
    row = dict(round=int(round_num), mode=mode, fixture=fixture, edit=edit,
               dpi=int(dpi), kind=kind, checks=len(checks),
               verified_pages=sum(int(value(s, "pages")) for s in checks))
    if kind.startswith("burst-"):
        fields = ("burst_keys", "delivered", "cancelled", "send_span_ms",
                  "visible_p50_ms", "visible_p95_ms")
        row.update((field, value(lines[-1], field)) for field in fields)
        assert row["burst_keys"] == 30, path
        return row

    samples = [line for line in lines if line.startswith("sample=")]
    assert len(samples) == 20, path
    fields = ("p50_ms", "p95_ms", "visible_p50_ms", "visible_p95_ms")
    row.update((field, value(lines[-1], field)) for field in fields)
    row["pair_p50_ms"] = percentile([value(s, "pair_ms") for s in samples], 50)
    memory = next(s for s in lines if s.startswith("resident_processes="))
    for field in ("resident_processes", "pss_kib", "published_shm_bytes"):
        row[field] = value(memory, field)
    advances = []
    for line in lines:
        if line.startswith("trace="):
            trace = json.loads(line[6:])
            if any(event[0] == "leaf-rollback" for event in trace):
                advances.extend(vals[2] for name, vals in stages(trace) if name == "frame")
    if advances:
        row["advance_p50_ms"] = percentile(advances, 50)
    return row


if __name__ == "__main__":
    rows = [collect(p) for p in sorted(Path(sys.argv[1]).glob("*.*.*.*.*.*.log"))]
    fields = list(dict.fromkeys(key for row in rows for key in row))
    with Path(sys.argv[2]).open("w", newline="") as target:
        writer = csv.DictWriter(target, fields)
        writer.writeheader()
        writer.writerows(rows)
