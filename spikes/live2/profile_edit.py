"""Collect instructions from the resumed snapshot through engine exit."""
import json
import os
import subprocess
from pathlib import Path

root = Path("fixtures/zh-thesis")
edit = next(row for row in map(json.loads, Path("fixtures/edits/page10.jsonl").read_text().splitlines())
            if row["fixture"] == root.name)
source = (root / edit["path"]).read_bytes()
offset = source.index(edit["before"].encode())

with subprocess.Popen(["/build/release/leaf-live", root, "/tmp"],
                      stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True) as proc:
    for request in (dict(op="open", path="main.tex", text=(root / "main.tex").read_text()),
                    {"op": "change", "path": edit["path"], "from": offset,
                     "to": offset + len(edit["before"].encode()), "text": edit["after"]}):
        if request["op"] == "change":
            Path(os.environ["LEAF_PROFILE_EDIT"]).touch()
        proc.stdin.write(json.dumps(request) + "\n")
        proc.stdin.flush()
        while True:
            frame = json.loads(proc.stdout.readline())
            if frame["event"] == "frame":
                break
        if frame["diagnostics"] or not frame["pages"]:
            raise RuntimeError(frame)
    proc.stdin.write('{"op":"quit"}\n')
    proc.stdin.flush()
