"""PFN experiment. Only a pair retained by the local fixture enters the comparison."""
from collections import Counter
import csv
import json
import os
from pathlib import Path
import re
import time

import pfn
import shadow
from runner import CompareSession, terminate, pss
from state import group_pss

class FastSession(CompareSession):
    def __init__(self,tmp,target):
        super().__init__(tmp,target)
        self.ship={}
        self.reference_pairs=[]
        self.reference={}
        self.tmp=tmp

    def event(self,tag,phase,pid,parent,page,keeper):
        self.seen.add(pid)
        self.audit.take(pid)
        if phase not in ("O","N"):
            return
        if tag=="F" and self.rootpid is None:
            self.rootpid=pid
            self.audit_start=len(self.audit.identity_calls)
        if tag=="F" and pid!=self.rootpid:
            self.same_root=False
        if tag=="S":
            self.ship[phase,page]=(pid,time.time_ns())
            self.detail.kernel(phase,page,pid)
        if tag!="K":
            return
        self.seen.add(keeper)
        if page<self.target:
            terminate(keeper)
        elif phase=="O":
            self.snapshots[page]=(keeper,None)
            group=group_pss(pid)
            self.pss_peak=max(self.pss_peak,group)
            while self.snapshots and group>1464843:
                discard,_=self.snapshots.pop(min(self.snapshots))
                terminate(discard)
                self.evicted+=1
                group=group_pss(pid)
        elif page in self.snapshots:
            old,_=self.snapshots.pop(page)
            self.jobs.append(self.pool.submit(self.pair_fast,page,old,keeper))
        else:
            terminate(keeper)

    def pair_fast(self,page,old,new):
        try:
            # The allocation/ELF classification census is deliberately excluded.
            result=pfn.compare(old,new,True)
            row=dict(page=page,**result,decision_ms=(time.monotonic_ns()-self.new_start)/1e6)
            self.rows.append(row)
            # Keep expensive coverage measurements out of the queue of attempts.
            if page in (self.target,self.target+1,self.target+2):
                self.reference_pairs.append((page,old,new))
                return
        except BaseException:
            terminate(old);terminate(new)
            raise
        terminate(old);terminate(new)

    def finish(self):
        for job in self.jobs: job.result()
        self.audit.take(-1)
        for page,old,new in self.reference_pairs:
            try:
                self.reference[page]={name:pfn.compare(old,new,mode,census=True)
                        for name,mode in (("pfn",1),("unprivileged",0),("skipped_byte_oracle",2))}
            finally:
                terminate(old);terminate(new)

    def report(self,out,tmp,name,scenario,old_pixels,new_pixels,edit,off):
        old_pages=old_pixels.decode().splitlines()
        new_pages=new_pixels.decode().splitlines()
        intervals={}
        totals=Counter()
        # The trace includes syscall results, complete stat structures and failing
        # lookups. A comparison uses actual returned values, never just arguments.
        for trace in (tmp/"stat").glob("syscall.*"):
            pid=int(trace.suffix[1:]); seq=[]
            for line in trace.read_text(errors="replace").splitlines():
                match=re.match(r"(\d+)\.(\d+)\s+(\w+)\((.*)",line)
                if not match: continue
                sec,frac,call,rest=match.groups()
                stamp=int(sec)*10**9+int(frac.ljust(9,"0"))
                if call not in ("stat","stat64","lstat","fstat","newfstatat","fstatat64","statx","access","faccessat","faccessat2"):
                    continue
                seq.append((stamp,call,rest))
                totals[call]+=1
            intervals[pid]=seq
        if not totals: raise RuntimeError("missing returned metadata trace")
        def window(start,end):
            return sorted(((ts,op,details) for seq in intervals.values() for ts,op,details in seq
                           if start<=ts<end),key=lambda entry:entry[0])
        def signatures(rows): return [(op,details) for _,op,details in rows]
        reads,_,_,_=self.old_proof
        for r in self.rows:
            k=r["page"];told=self.ship["O",k][1];tnew=self.ship["N",k][1]
            left=window(self.old_meta_start,told)
            right=window(self.new_meta_start,tnew)
            tail=window(told,self.old_meta_end)
            newsuffix=window(tnew,self.new_meta_end)
            prior=signatures(left)==signatures(right)
            r.update(old_meta_prefix=len(left),new_meta_prefix=len(right),metadata_prefix_equal=int(prior),
                     old_meta_suffix=len(tail),metadata_suffix_equal=int(signatures(tail)==signatures(newsuffix)),
                     suffix_pixels_equal=int(old_pages[k:]==new_pages[k:]))
            overlap,mutable=shadow.input_at_shipout(tmp/"front",k,reads,edit["path"],off,edit["before"].encode(),edit["after"].encode())
            r.update(edited_bytes_read=overlap,different_future_files=len(mutable))
            if r["result"] and prior and not tail and not overlap and not mutable and k<len(old_pages):
                raise RuntimeError("full certificate requires validated protocol, compile and metadata boundaries")
        ordered=sorted(self.rows,key=lambda item:item["page"])
        fields=list(dict.fromkeys(key for row in ordered for key in row))
        with (out/f"{name}-{scenario}.csv").open("w") as fp:
            w=csv.DictWriter(fp,fields);w.writeheader();w.writerows(ordered)
        (out/"reference.json").write_text(json.dumps(self.reference))
        (out/"metadata.json").write_text(json.dumps(dict(totals)))
        (out/"pixels.json").write_text(json.dumps({"old":old_pages,"new":new_pages}))
        print("checked",name,scenario,"pairs",len(self.rows),"same_engine_fresh",len(old_pages)+len(new_pages),
              "eligible_memory",sum(r["result"] for r in self.rows),"metadata_calls",sum(totals.values()),flush=True)
