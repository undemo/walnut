"""Forward saved UTF-8 sources to a resident prototype, one revision at a time."""
import json
import shutil
import subprocess
import sys
import time
from pathlib import Path


def exchange(process, message, output):
    process.stdin.write(json.dumps(message) + "\n")
    process.stdin.flush()
    for line in process.stdout:
        frame = json.loads(line)
        if frame["event"] == "frame":
            break
    else:
        raise RuntimeError(f"driver exited with status {process.wait()}")
    for index in frame["changed"]:
        page = frame["pages"][index - 1]
        if "image" not in page:
            continue
        output.mkdir(parents=True, exist_ok=True)
        dest = output / f"page-{index}.png"
        stage = dest.with_suffix(".tmp")
        if page["format"] == "qoi":
            subprocess.run(["/texpresso/live2/build/leaf-export", page["image"], stage], check=True)
        else:
            shutil.copyfile(page["image"], stage)
        stage.replace(dest)
    if frame["pages"] and "image" in frame["pages"][0]:
        for dest in output.glob("page-*.png"):
            if int(dest.stem.split("-")[1]) > len(frame["pages"]):
                dest.unlink()
    print(json.dumps({key: frame[key] for key in
                      ("revision", "changed", "diagnostics")}, ensure_ascii=False),
          flush=True)


def main(engine, project):
    project = Path(project)
    output = Path("out/watch") / engine / project.name
    files = {p: p.read_text() for p in project.rglob("*.tex")}
    command = ["/usr/bin/python3", "spikes/driver.py", engine, str(project), str(output)]
    with subprocess.Popen(command, stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          text=True) as process:
        try:
            exchange(process, {"op": "open", "path": "main.tex",
                               "text": files[project / "main.tex"]}, output)
            while True:
                time.sleep(0.1)
                for path in project.rglob("*.tex"):
                    text = path.read_text()
                    if files.get(path) != text:
                        exchange(process, {"op": "open", "path": str(path.relative_to(project)),
                                           "text": text}, output)
                        files[path] = text
        except KeyboardInterrupt:
            pass
        finally:
            process.stdin.write('{"op":"quit"}\n')
            process.stdin.flush()


if __name__ == "__main__":
    main(*sys.argv[1:])
