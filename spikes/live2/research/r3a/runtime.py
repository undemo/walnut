"""Observe library symbol resolution and the XeTeX wall-clock primitive in fresh engines."""
import csv
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/"r1"))
from runner import CompareSession, ROOT, TUNABLES, pixels, request

def render(root, text, directory, debugging=False):
    env = dict(os.environ, LEAF_TEXPRESSO=str(ROOT/"texpresso"), GLIBC_TUNABLES=TUNABLES,
               LEAF_R2_PIN="1")
    if debugging:
        env["LEAF_R3_BINDINGS"]=str(directory/"bindings")
    session = CompareSession(directory,1)
    try:
        with subprocess.Popen(["/build/release/leaf-live",root,directory],stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE,text=True,env=env) as process:
            result=pixels(request(process,dict(op="open",path="main.tex",text=text,visible=1))).decode().splitlines()
            process.stdin.write('{"op":"quit"}\n')
            process.stdin.flush()
    finally:
        session.close()
    return result

out=Path(sys.argv[1])
with tempfile.TemporaryDirectory() as directory:
    directory=Path(directory)
    os.environ.update(LEAF_R3_AUDIT="1", LEAF_R2_OUT=str(directory))
    paper=Path("fixtures/zh-thesis").resolve()
    pages=render(paper,(paper/"main.tex").read_text(),directory,True)
    bindings=set()
    files=[]
    for log in directory.glob("bindings.*"):
        data=log.read_text(errors="replace")
        if not re.search(r"initialize program: [^\n]*texpresso-xetex|transferring control: [^\n]*texpresso-xetex",data):
            continue
        files.append(log.name)
        for obj,source,func in re.findall(r"binding file (.*?) \[\d+\] to (.*?) \[\d+\]:.*?symbol .(.*?)'",data):
            if func.startswith(("pthread_","__pthread_","dlopen","dlsym","gettimeofday","clock_gettime","time")):
                bindings.add((Path(obj).name,Path(source).name,func))
    if not files or not bindings:
        print("available programs",sorted(set(s for log in directory.glob("bindings.*")
              for s in re.findall(r"initialize program: (.+)",log.read_text(errors="replace")))))
        raise RuntimeError("missing XeTeX dynamic-linker record")
    with (out/"live2-r3-bindings.csv").open("w") as stream:
        w=csv.writer(stream); w.writerow(("caller","provider","symbol")); w.writerows(sorted(bindings))
    paper=directory/"paper";paper.mkdir()
    source=r"""\documentclass{article}
\pagestyle{empty}
\begin{document}
First fixed page.\newpage Second fixed page.\newpage Third fixed page.
\newpage Clock value: \number\elapsedtime.
\end{document}
"""
    (paper/"main.tex").write_text(source)
    clocks=[render(paper,source,directory) for _ in range(3)]
    assert all(len(run)==4 and run[:3]==clocks[0][:3] for run in clocks)
    print("same-engine static pages",len(pages),"engine binding logs",len(files),"bindings",len(bindings))
    with (out/"live2-r3-clock.csv").open("w") as stream:
        w=csv.writer(stream);w.writerow(("run","page","pixels"))
        for i,run in enumerate(clocks,1):
            for page,digest in enumerate(run,1): w.writerow((i,page,digest))
    print("clock page distinct hashes",len({run[-1] for run in clocks}))
