"""Resident JSONL prototype driver. Each session owns a temporary source tree."""
import argparse
import hashlib
import json
import os
import shutil
import sys
import tempfile
from pathlib import Path
from time import perf_counter

from fullbuild.engine import FullBuild
from live.engine import Live
from protocol import CompileError


def write_png(dest, image):
    stage = dest.with_suffix(".tmp")
    stage.write_bytes(image)
    stage.replace(dest)


def serve(engine, root, output):
    pages = []
    for revision, line in enumerate(sys.stdin, 1):
        edit = json.loads(line)
        if edit["op"] == "quit":
            break
        path = (root / edit["path"]).resolve()
        path.relative_to(root)
        if edit["op"] == "change":
            data = path.read_bytes()
            before, after = edit["from"], edit["to"]
            if not 0 <= before <= after <= len(data):
                raise ValueError("invalid byte range")
            source = data[:before].decode() + edit["text"] + data[after:].decode()
        elif edit["op"] == "open":
            source = edit["text"]
        else:
            raise ValueError("unknown operation")
        path.write_text(source)
        start = perf_counter()
        diagnostics = []
        changed = []
        visible = edit.get("visible")
        if visible is not None and (type(visible) is not int or not 1 <= visible <= 2**31 - 1):
            raise ValueError("visible must be a positive page number")

        def publish_visible(page, image):
            if page != visible:
                raise ValueError("unexpected visible page")
            dest = output / "visible.png"
            write_png(dest, image)
            print(json.dumps(dict(event="visible", revision=revision, page=page,
                                  hash=hashlib.sha256(image).hexdigest(), png=str(dest),
                                  update_ms=(perf_counter() - start) * 1000)), flush=True)

        try:
            updated, images = engine.update(path, source, pages, visible, publish_visible)
            for index, image in images.items():
                dest = output / f"page-{index}.png"
                write_png(dest, image)
            for page in pages[len(updated):]:
                Path(page["png"]).unlink(missing_ok=True)
            pages = [dict(page, png=str(output / f"page-{page['index']}.png"))
                     for page in updated]
            changed = list(images)
        except CompileError as error:
            diagnostics.append({"severity": "error", "message": str(error)})
        print(json.dumps(dict(event="frame", revision=revision, pages=pages,
                              changed=changed, diagnostics=diagnostics,
                              timings={"rasterized": engine.rasterized,
                                       "update_ms": (perf_counter() - start) * 1000})),
              flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("engine", choices=["live", "fullbuild", "live2"])
    parser.add_argument("project", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    if args.engine == "live2":
        os.execl("/build/release/leaf-live", "leaf-live", args.project, args.output)
    output = args.output.resolve()
    output.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp) / "paper"
        shutil.copytree(args.project, root)
        engine = (Live if args.engine == "live" else FullBuild)(root, Path(tmp))
        try:
            serve(engine, root, output)
        finally:
            engine.close()


if __name__ == "__main__":
    main()
