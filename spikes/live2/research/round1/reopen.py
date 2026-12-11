import tempfile, pathlib, json, os, subprocess
with tempfile.TemporaryDirectory() as work:
 root=pathlib.Path(work)
 text=r"""\documentclass{article}
\pagestyle{empty}
\begin{document}
\input{phrase}\newpage
second physical page\newpage
third physical page\newpage
fourth physical page\newpage
\input{phrase}
\end{document}
"""
 (root/"main.tex").write_text(text)
 (root/"phrase.tex").write_text("AAAA\n")
 with subprocess.Popen(["/build/release/leaf-live",root,"/tmp"],stdin=-1,stdout=-1,text=True) as p:
  def exchange(m):
   p.stdin.write(json.dumps(m)+"\n");p.stdin.flush()
   for line in p.stdout:
    f=json.loads(line)
    if f["event"]=="frame":
     assert not f["diagnostics"],f
     return [x["hash"] for x in f["pages"]]
   raise RuntimeError("missing frame")
  old=exchange(dict(op="open",path="main.tex",text=text))
  pathlib.Path("/tmp/edit").touch()
  new=exchange({"op":"change","path":"phrase.tex","from":0,"to":4,"text":"BBBB"})
  p.stdin.write('{"op":"quit"}\n');p.stdin.flush()
 print("pixel_changed",[i+1 for i,(a,b) in enumerate(zip(old,new)) if a!=b])
 for i in range(1,len(new)+1):
  a,b=[pathlib.Path(f"/tmp/probe-{v}-{i}") for v in (0,1)]
  print("page",i,"state_equal",a.read_bytes()==b.read_bytes() if a.exists() and b.exists() else None)
