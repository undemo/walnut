"""Summarize completed R2 fixtures. Reject missing census or unverified results."""
from collections import Counter,defaultdict
from pathlib import Path
import csv
import re
import sys
from statistics import median

root,dest=map(Path,sys.argv[1:])
def rows(path):
    with path.open() as f:return list(csv.DictReader(f))
def save(name,data):
    with (dest/f"live2-r2-{name}.csv").open("w") as f:
        w=csv.DictWriter(f,fieldnames=data[0]);w.writeheader();w.writerows(data)
def p95(values):
    v=sorted(values)
    return v[(95*len(v)+99)//100-1]
def category(symbol):
    if " -> " in symbol:return "allocation layout"
    if symbol.startswith("TeX:"):return "TeX array"
    if symbol.startswith("r1-xetex:"):return "XeTeX ELF object"
    if symbol.startswith("txp_client."):return "TeXpresso protocol"
    if symbol.startswith("txp_input."):return "TeXpresso input slot"
    if symbol.startswith("ELF:"):return "ELF section or relocation"
    if symbol=="glibc:pthread.tid":return "kernel TID in TLS"
    if symbol.startswith("glibc:"):return "glibc heap"
    if symbol.startswith("stack:"):return "stack"
    if symbol.startswith("lib"):return "library ELF object"
    return "other"

pairs=[];detail=[];cost=[];counts=[];summaries=[];kernel=[];loads=(root/"host.log").read_text()
for folder in sorted(p for p in root.iterdir() if p.is_dir()):
    scenario=folder.name
    mode=scenario.split("-")[-1]
    frame=next(p for p in folder.glob("*.csv") if p.stem.startswith(("zh-","macro-","equation-","float-","reopened-")))
    st=rows(frame)
    log=folder.with_suffix(".log").read_text().splitlines()
    check=next(l for l in log if " pairs " in l and " verified " in l)
    for good in ("same_root True","unexpected_forks 0","unattributed False","unsafe_audit False"):
        assert good in check,(scenario,good)
    assert all(int(x["oracle_misses"])==0 and int(x["maps_equal"]) for x in st)
    def v(key):return [float(x[key]) for x in st]
    verified=int(check.split(" verified ")[1])
    loads+='\n'+scenario+'\n'+'\n'.join(l for l in log if re.match(r'^\d+\.\d+ ',l) or l==check)+'\n'
    hist=defaultdict(Counter)
    for r in rows(folder/"bytes.csv"):
        hist[int(r["page"])][r["symbol"],r["state"]]+=int(r["different_bytes"])
    aggregate=Counter()
    for d in hist.values():aggregate.update(d)
    for (symbol,state),n in sorted(aggregate.items()):
        detail.append(dict(scenario=scenario,region=category(symbol),symbol=symbol,state=state,different_bytes=n))
    causes=defaultdict(dict)
    for r in rows(folder/"candidates.csv"):causes[r["reason"]][int(r["page"])]=int(r["pages"])
    for reason,record in causes.items():
        amount=[record.get(int(r["page"]),0) for r in st]
        counts.append(dict(scenario=scenario,cause=reason,p50=median(amount),minimum=min(amount),maximum=max(amount)))
    for r in rows(folder/"matching.csv"):cost.append(dict(scenario=scenario,**r))
    kern=Counter((x["field"], x["type"] if not x["type"].endswith("texpresso.log") else "engine log",x["different_fields"]) for x in rows(folder/"kernel.csv"))
    for (field,kind,changed),n in sorted(kern.items()):
        kernel.append(dict(scenario=scenario,field=field,kind=kind,changed=changed,pages=n))
    only=[]
    for r in st:
        p=int(r["page"]);d=hist[p]
        raw=int(r["raw_different_bytes"]);inactive=int(r["stack_excludable"])
        assert sum(d.values())==raw and raw>=inactive and int(r["kernel_fields_different"])>0
        extra=raw-inactive-d["glibc:pthread.tid","kernel-thread-id"]
        if extra==0:only.append(p)
        pairs.append(dict(scenario=scenario,**r,besides_inactive_stack_and_tid=extra))
    failures=v("early_reject_ms")
    follow=[t for t in v("history_fail_ms") if t>=0]
    summary=dict(scenario=scenario,boundaries=len(st),useful=len(st)-1,positive=0,first_converging="",
                 just_tid_and_dead_stack=len(only),first_just_tid_and_dead_stack=min(only,default=""),
                 bytes_p50=median(v("raw_different_bytes")),fail_p50_ms=round(median(failures),5),fail_p95_ms=round(p95(failures),5),
                 memory_history_rejections=len(follow),kernel_sample_p50_ms=round(median(v("kernel_sample_ms")),4),
                 candidates_p50=int(median(v("candidate_pages"))),table_matches=int(sum(v("frontend_table_equal"))),
                 fence_matches=int(sum(v("frontend_fences_equal"))),trace_matches=int(sum(v("frontend_trace_equal"))),
                 future_input_matches=int(sum(v("observed_future_input_equal"))),oracle_misses=0,verified_pages=verified)
    summaries.append(summary)
for name,data in (("summary",summaries),("bytes",detail),("candidates",counts),("matching",cost),("kernel",kernel),("pairs",pairs)):
    save(name,data)
(dest/"live2-r2-load.log").write_text(loads)
