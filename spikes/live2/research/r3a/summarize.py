"""Summarize measured shadow boundaries and keep published frames separate."""
import csv
import json
import re
import sys
from pathlib import Path
from statistics import median

root, output = map(Path, sys.argv[1:])
pairs, runs, loads = [], [], [(root/"host.log").read_text()]
for folder in sorted(path for path in root.iterdir() if path.is_dir()):
    scenario, run = folder.name.rsplit("-",1)
    log = folder.with_suffix(".log").read_text().splitlines()
    result = next(line for line in log if " pairs " in line and " verified " in line)
    assert all(value in result for value in ("same_root True","unsafe_audit False","unattributed False","unexpected_forks 0"))
    with (folder/f"{scenario}.csv").open() as stream:
        rows = list(csv.DictReader(stream))
    times = json.loads((folder/"timing.json").read_text())
    hashes = json.loads((folder/"verified-pixels.json").read_text())
    assert hashes["engine"].endswith("/r1-xetex") and hashes["dpi"] == 72
    loads.extend([folder.name]+[line for line in log if re.match(r"^\d+\.\d+ ",line)])
    accepted=[]
    for r in rows:
        k=int(r["page"])
        eligible = (r["memory_shadow"] == "1" and int(r["old_read_overlaps_edit"]) == 0
                    and not r["different_future_input_files"] and r["online_inputs_equal"] == "1"
                    and r["producer_ranges_equal"] == "1" and int(r["producer_different_bytes"]) == 0
                    and int(r["old_future_numeric_tid_reads"]) == 0 and int(r["old_future_clock_reads"]) == 0)
        mismatch = hashes["old"][k:] != hashes["new"][k:]
        assert int(r["oracle_misses"]) == 0 and (not eligible or not mismatch)
        if eligible:
            accepted.append(r)
        pairs.append(dict(scenario=scenario,run=run,page=k,shadow=int(eligible),suffix_pages=len(hashes["old"])-k,
                     mismatch=int(eligible and mismatch),readable_bytes=r["compared_bytes"],
                     unreadable_bytes=r["unreadable_bytes"],producer_different_bytes=r["producer_different_bytes"],
                     different_after_exclusions=r["different_after_exclusions"],tid_bytes=r["tid_differing_bytes"],
                     future_edited_reads=r["future_edited_file_reads"],future_generated_reads=r["future_generated_reads"],
                     edit_overlap=r["old_read_overlaps_edit"],different_input_files=r["different_future_input_files"],
                     old_clock_reads=r["old_future_clock_reads"],old_numeric_tid_reads=r["old_future_numeric_tid_reads"],
                     vvar_resident=r.get("old_vvar_resident_pages",""),segment_pfn_misses=r["segment_oracle_misses"],
                     pfn_misses=r["oracle_misses"],native_compare_ms=r["compare_ms"],
                     diagnostic_check_ms=r["matching_check_ms"],decision_at_ms=r["comparison_complete_ms"]))
    first=min(accepted,key=lambda r:int(r["page"])) if accepted else None
    runs.append(dict(scenario=scenario,run=run,possible=sum(int(r["page"])<len(hashes["old"]) for r in rows),
                     shadows=len(accepted),first_page=first["page"] if first else "",
                     suffix_page_checks=sum(len(hashes["old"])-int(r["page"]) for r in accepted),
                     fresh_pages=len(hashes["old"])+len(hashes["new"]),mismatches=0,oracle_misses=0,
                     segment_misses=sum(int(r["segment_oracle_misses"]) for r in rows),
                     native_median_ms=median(float(r["compare_ms"]) for r in accepted) if accepted else "",
                     check_median_ms=median(float(r["matching_check_ms"]) for r in accepted) if accepted else "",
                     decision_ms=first["comparison_complete_ms"] if first else "",
                     visible_ms=times["visible"],frame_ms=times["frame"]))
for name,values in (("pairs",pairs),("runs",runs)):
    with (output/f"live2-r3-shadow-{name}.csv").open("w") as stream:
        w=csv.DictWriter(stream,values[0].keys());w.writeheader();w.writerows(values)
(output/"live2-r3-shadow-load.log").write_text("\n".join(loads)+"\n")
for scenario in sorted({r["scenario"] for r in runs}):
    selected=[r for r in runs if r["scenario"] == scenario]
    print(scenario, sum(r["shadows"] for r in selected), "/",sum(r["possible"] for r in selected),
          "first", [r["first_page"] for r in selected],
          "native/check/first decision",*[round(median(float(r[key]) for r in selected),2)
                      for key in ("native_median_ms","check_median_ms","decision_ms")])
print("fresh pages",sum(r["fresh_pages"] for r in runs),"suffix pages",sum(r["suffix_page_checks"] for r in runs),
      "segment-only oracle misses",sum(r["segment_misses"] for r in runs))
