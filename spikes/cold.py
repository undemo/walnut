"""Compare fresh driver processes with and without a saved project preamble."""
import hashlib
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path

from format import BOUNDARY, format_source, tex_root


def first(engine, project, **settings):
    command = ["/build/release/leaf-bench", engine, str(project), "--first"]
    run = subprocess.run(command, env={**os.environ, **settings},
                         text=True, capture_output=True)
    if run.returncode:
        raise RuntimeError(run.stderr)
    print(run.stdout.strip(), flush=True)
    directory = Path("out") / engine / project.name
    return {p.name: hashlib.sha256(p.read_bytes()).digest()
            for p in directory.glob("page-*.png")}


def compare(engine, project, settings, reference, repeats=1):
    for _ in range(repeats):
        if first(engine, project, **settings) != reference:
            raise ValueError("cached and ordinary builds produced different PNGs")


def measure(engine, fixture, scratch):
    os.environ["LEAF_TEX_VIEW"] = str(tex_root())
    project = scratch / fixture.name
    shutil.copytree(fixture, project)
    main = project / "main.tex"
    prefix, marker, body = main.read_text().partition(BOUNDARY)
    if not marker:
        raise ValueError("fixture has no preamble boundary")
    base = {"LEAF_FORMAT": "off", "XDG_CACHE_HOME": str(scratch / "base")}
    print(f"{engine} {fixture.name} base format miss", flush=True)
    reference = first(engine, project, **base)
    print("base format hit, project prefix compiled at open", flush=True)
    compare(engine, project, base, reference, repeats=3)

    enabled = {"LEAF_FORMAT": "on", "XDG_CACHE_HOME": str(scratch / "project")}
    if engine == "live":
        # TeXpresso bootstraps its native format from xelatex.ini in the project.
        # This temporary fixture is immutable for the duration of the cold test.
        initializer = tex_root() / "xelatex.ini"
        (project / "xelatex.ini").write_text(format_source(str(initializer)))
        (project / "prefix.tex").write_text(prefix)
        main.write_text(body)
    else:
        enabled["LEAF_FORMAT_DIR"] = str(scratch / "formats")
    print("project format miss", flush=True)
    compare(engine, project, enabled, reference)
    print("project format hit", flush=True)
    compare(engine, project, enabled, reference, repeats=3)
    print("all PNGs match the ordinary build for this engine", flush=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(dir="/cache") as tmp:
        measure(sys.argv[1], Path(sys.argv[2]), Path(tmp))
