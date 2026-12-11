from collections import Counter
import csv
import os
import struct
import sys
from pathlib import Path
import tempfile
import time
import kernel
from match import measure,parallel_compare,ranges
from observe import View,PAGE
from state import PRESENT,SWAPPED,EXCLUSIVE

def append(path,fields,row):
    first=not path.exists()
    with path.open("a") as f:
        w=csv.writer(f)
        if first: w.writerow(fields)
        w.writerow(row)

class Detail:
    def __init__(self,out):
        self.out=out
        self.out.mkdir(exist_ok=True,parents=True)
        self.saved={}
        self.recent=[]
        self.dump=None
        self.early=-1
        self.sample_ms={}
        self.native_sample={}
        self.cpus=os.sched_getaffinity(0)
        self.calibrated=False
        self.gate=None
        self.producer_copies=None
        self.producers={}
        self.queues={}
        if os.getenv("LEAF_R3_AUDIT"):
            sys.path.insert(0,str(Path(__file__).resolve().parent.parent/"r3a"))
            import gate
            self.gate=gate
            from producer import ProducerCopies
            self.producer_copies=ProducerCopies()
    def kernel(self,phase,page,pid):
        start=time.monotonic_ns()
        self.saved[phase,page],self.native_sample[phase,page]=kernel.snapshot(pid)
        self.sample_ms[phase,page]=(time.monotonic_ns()-start)/1e6
        if self.gate:
            self.producers[phase,page]=pid,self.gate.tasks(pid)
    def early_mismatch(self,page,old,new):
        start=time.monotonic_ns()
        if self.recent:
            a=os.open(f"/proc/{old}/mem",os.O_RDONLY)
            b=os.open(f"/proc/{new}/mem",os.O_RDONLY)
            try:
                for addr in self.recent:
                    if os.pread(a,1,addr)!=os.pread(b,1,addr):
                        return (time.monotonic_ns()-start)/1e6,"memory"
            except OSError:
                return (time.monotonic_ns()-start)/1e6,"inaccessible"
            finally: os.close(a);os.close(b)
        if self.saved["O",page]!=self.saved["N",page]:
            return (time.monotonic_ns()-start)/1e6,"kernel"
        return -1,"unresolved"
    def prepare(self,page,old,new):
        self.decision,basis=self.early_mismatch(page,old,new)
        self.early=self.decision if basis=="memory" else -1
        # The mandatory diagnostic census runs even after the eligibility check returns.
        self.dump=tempfile.TemporaryFile()
    def fd(self):return self.dump.fileno()
    def initial(self,image):
        remaining=set(image.candidates)
        for m in image.maps:
            if m.flags!="rw-p" or m.name.startswith("/"):continue
            for i,bits in enumerate(m.words,m.lo):
                if bits&PRESENT and bits&EXCLUSIVE and not bits&SWAPPED:remaining.discard(i)
        return remaining
    def inspect(self,page,oldpid,newpid,old,new,base,candidates):
        if self.decision<0 and old.text==new.text:
            # A complete raw match is sufficient for the memory condition only.
            start=time.monotonic_ns()
            _,raw_match=parallel_compare(oldpid,newpid,ranges(old,candidates,set(),False),self.cpus)
            if not raw_match:self.decision=(time.monotonic_ns()-start)/1e6
        self.dump.seek(0)
        diffs={address//PAGE:int.from_bytes(bits,"little") for address,bits in struct.iter_unpack("=Q512s",self.dump.read())}
        self.dump.close()
        counts=Counter()
        a,b=View(oldpid,old,diffs),View(newpid,new,diffs)
        choices=[]
        try:
            for p,mask in diffs.items():
                ax=list(a.segments(p));bx=list(b.segments(p))
                for lo,hi,sym,state in ax:
                    for l,h,other,otherstate in bx:
                        left,right=max(lo,l),min(hi,h)
                        if right<=left:continue
                        bits=(mask>>left)&((1<<(right-left))-1)
                        if not bits: continue
                        same=(sym,state)==(other,otherstate)
                        name=sym if same else sym+" -> "+other
                        desc=state if same else state+" -> "+otherstate
                        counts[name,desc]+=bits.bit_count()
                        if same and ((state=="object" and sym.startswith("r1-xetex:")) or (sym=="stack:active" and a.sp==b.sp) or state in ("protocol","kernel-thread-id")):
                            choices.append(p*PAGE+left+(bits&-bits).bit_length()-1)
            self.recent=choices[:64]
            assert sum(counts.values())==sum(mask.bit_count() for mask in diffs.values())
            for (symbol,state),n in sorted(counts.items()):
                append(self.out/"bytes.csv",["page","symbol","state","different_bytes"],[page,symbol,state,n])
            ka,kb=kernel.decode(self.saved["O",page]),kernel.decode(self.saved["N",page])
            kd=[k for k in sorted(ka.keys()|kb.keys()) if ka.get(k)!=kb.get(k)]
            for k in kd:
                # Record descriptor type and which attributes changed, never socket contents.
                x,y=ka.get(k),kb.get(k)
                fields=[]
                if k.startswith("fd/") and x and y:
                    if x[0]!=y[0]:fields.append("target")
                    u=dict(z.split(":",1) for z in x[1].splitlines() if ":" in z)
                    v=dict(z.split(":",1) for z in y[1].splitlines() if ":" in z)
                    fields.extend(n for n in u.keys()|v.keys() if u.get(n)!=v.get(n))
                    desc=x[0].split(":")[0]
                else:desc="process";fields=["value"]
                append(self.out/"kernel.csv",["page","field","type","different_fields"],[page,k,desc," ".join(sorted(fields))])
            causes=Counter()
            for m in base.maps:
                for i,bits in enumerate(m.words,m.lo):
                    if i not in candidates:continue
                    if m.flags!="rw-p" or m.name.startswith("/"): reason="unsupported-mapping"
                    elif bits&SWAPPED:reason="swapped-at-S"
                    elif not bits&PRESENT:reason="not-present-at-S"
                    elif bits&EXCLUSIVE:reason="exclusive-at-S"
                    else:reason="post-S-union"
                    causes[reason]+=1
            causes["outside-S"]=len(candidates)-sum(causes.values())
            for reason,n in sorted(causes.items()):
                append(self.out/"candidates.csv",["page","reason","pages"],[page,reason,n])
            same_base=sum(old.pfns.get(i)==new.pfns.get(i)==base.pfns[i] for i in candidates if i in base.pfns)
            legacy_extra=len(base.candidates-candidates)
            if not self.calibrated:
                n,serial,parallel=measure(oldpid,newpid,old,candidates,diffs,self.cpus)
                append(self.out/"matching.csv",["page","bytes","serial_ms","four_core_ms"],[page,n,serial,parallel])
                self.calibrated=True
            inactive=counts["stack:below_sync_sp","inactive"] if a.sp==b.sp else 0
            same_stack=a.tex["input_stack"]==b.tex["input_stack"] and a.number("input_ptr")==b.number("input_ptr")
            input_tail=counts["TeX:input_stack","above-next-slot"] if same_stack else 0
            identity={}
            if self.gate:
                identity=self.gate.inspect(self.front,page,oldpid,newpid,self.producers["O",page],
                        self.producers["N",page],ka,kb,a,b)
                for phase,side in (("O","old"),("N","new")):
                    identity[f"{side}_unread"],identity[f"{side}_unsent"]=self.queues[phase,page]
            return dict(raw_different_bytes=sum(counts.values()),stack_excludable=inactive,
                        different_after_stack=sum(counts.values())-inactive,
                        input_stack_excludable=input_tail,different_after_exclusions=sum(counts.values())-inactive-input_tail,
                        identical_to_base_pfn=same_base,pre_root_exclusive_avoided=legacy_extra,
                        kernel_fields_different=len(kd),history_fail_ms=self.early,early_reject_ms=self.decision,
                        kernel_sample_ms=self.sample_ms["N",page],native_kernel_ms=self.native_sample["N",page],
                        old_chunks=a.chunks,new_chunks=b.chunks,**identity)
        finally: a.close();b.close()
