from collections import Counter
from pathlib import Path
import csv
import subprocess
import sys
import tempfile

sys.path.insert(0,str(Path(__file__).resolve().parent.parent/'r1'))
from runner import Audit

with tempfile.TemporaryDirectory() as tmp:
    audit=Audit(Path(tmp))
    try:
        with (Path(tmp)/"append.log").open("ab") as log:
            child=subprocess.Popen(["/tmp/leaf-r3-control"],stdout=log,stderr=log)
            assert child.wait()==0
        audit.take(-1)
        got=Counter(name for pid,name,_ in audit.identity_calls if pid==child.pid)
        wanted={"identity.getpid","identity.gettid","identity.tgkill","logfd.read","logfd.lseek"}
        assert all(got[name]>0 for name in wanted),got
        with open(sys.argv[1],"w") as stream:
            w=csv.writer(stream);w.writerow(("operation","observed_count"))
            w.writerows(sorted(got.items()))
    finally:
        audit.close()
