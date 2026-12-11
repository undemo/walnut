from pathlib import Path
import csv
import os
import subprocess
import sys
import tempfile
from runner import Audit, ROOT
from state import Image, PAGE

out=Path(sys.argv[1])
with out.open("w") as target:
    writer=csv.writer(target)
    writer.writerow(("case","maps_equal","focus_pfn_changed","focus_byte_changed","unaudited_focus_misses","audit_count","audited_focus_misses","whole_address_space_misses"))
    for case in ("discard","free","remove","failed-remove","unmap","fixed","move","grow","brk","private-file"):
        with tempfile.TemporaryDirectory() as tmp:
            audit=Audit(Path(tmp))
            try:
                with subprocess.Popen([ROOT/"r1-cases",case],stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as proc:
                    s,o,n,address=map(int,proc.stdout.readline().split())
                    anchor,old,new=Image(s),Image(o),Image(n)
                    assert any(anchor.pfns.values()), "privileged oracle required"
                    records=audit.take(n)
                    assert records,"missing syscall audit"
                    p=address//PAGE
                    read=[]
                    for pid in (o,n):
                        with open(f"/proc/{pid}/mem","rb",buffering=0) as mem: read.append(os.pread(mem.fileno(),1,address))
                    base=anchor.candidates|old.candidates|new.candidates
                    corrected=base|old.audited(records)|new.audited(records)|anchor.audited(records)
                    for img in (old,new):
                        corrected.update(anchor.pfns.keys() ^ img.pfns.keys())
                    changed=anchor.pfns.get(p)!=new.pfns.get(p)
                    missed=sum(a not in corrected and anchor.pfns.get(a)!=frame for img in (old,new) for a,frame in img.pfns.items())
                    writer.writerow([case,int(old.text==new.text),int(changed),int(read[0]!=read[1]),int(changed and p not in base),len(records),int(changed and p not in corrected),missed])
                    target.flush()
                    proc.stdin.write("x");proc.stdin.flush()
                assert proc.returncode==0
                if missed:
                    raise RuntimeError(f"{case}: oracle found {missed} uncovered pages")
            finally: audit.close()
