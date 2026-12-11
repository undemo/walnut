"""Retain the failed write-set oracle and per-document negative controls."""
import csv
import json
from pathlib import Path
import sys

failed, controls, dest=map(Path,sys.argv[1:])
with failed.open() as inp,(dest/"live2-r3-segment-failure.csv").open("w") as out:
    rows=csv.DictReader(inp);w=csv.writer(out)
    w.writerow(("page","candidate_pages","oracle_misses"))
    for row in rows: w.writerow([row[k] for k in ("page","candidate_pages","oracle_misses")])
with (dest/"live2-r3-adversarial.csv").open("w") as out:
    w=csv.writer(out);w.writerow(("fixture","pairs","input_overlapping_boundaries","shadow_accepts","shadow_errors","fresh_pages","oracle_misses"))
    for name in ("macro","equation","float","reopened"):
        folder=controls/name
        with (folder/f"{name}-adversarial.csv").open() as src: rows=list(csv.DictReader(src))
        verified=json.loads((folder/"verified-pixels.json").read_text())
        eligible=[r for r in rows if r["input_shadow"]=="1"]
        result=(name,len(rows),sum(int(r["old_read_overlaps_edit"])>0 for r in rows),
                len(eligible),sum(int(r["shadow_pixel_mismatches"]) for r in eligible),
                len(verified["old"])+len(verified["new"]),sum(int(r["oracle_misses"]) for r in rows))
        w.writerow(result)
        assert result[4]==result[6]==0
