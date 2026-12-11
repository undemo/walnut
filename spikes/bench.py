"""Prepare the long survey in a private directory for one benchmark run."""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path


def long_survey(dest):
    source = Path("fixtures/zh-thesis")
    shutil.copytree(source / "figures", dest / "figures")
    (dest / "sections").mkdir()
    master = (source / "main.tex").read_text()

    def series(letter):
        includes = []
        for rel in re.findall(r"\\input\{(sections/[^}]+)\}", master):
            text = (source / f"{rel}.tex").read_text()
            text = re.sub(r"(\\(?:label|ref|eqref)\{)", r"\g<1>" + letter + "-", text)
            text = re.sub(r"H(?=\d{2}[abc]A)", letter, text)
            name = Path(rel).with_name(letter + "-" + Path(rel).name)
            (dest / name.with_suffix(".tex")).write_text(text)
            includes.append(r"\input{" + str(name) + "}")
        return "\n".join(includes)

    body = "\n".join(series(letter) for letter in "HIJ")
    start = master.index(r"\input{sections/")
    end = master.index(r"\begin{thebibliography}")
    (dest / "main.tex").write_text(master[:start] + body + "\n" + master[end:])


def main(engine, fixture, script, *options):
    with tempfile.TemporaryDirectory() as tmp:
        project = Path("fixtures") / fixture
        if fixture == "zh-long":
            project = Path(tmp) / fixture
            long_survey(project)
        edit_script = Path("fixtures/edits") / f"{script}.jsonl"
        environment = os.environ.copy()
        if script == "page10-figure":
            if fixture != "zh-long":
                project = Path(shutil.copytree(project, Path(tmp) / fixture))
            tool = Path(tmp) / "make-figure"
            subprocess.run(["cc", "-O2", "spikes/live2/figure.c", "-ljpeg", "-o", tool], check=True)
            image = project / "figures" / "large.jpg"
            subprocess.run([tool, image], check=True)
            print(f"figure_size_bytes={image.stat().st_size}", flush=True)
            edit_script = Path(tmp) / "figure.jsonl"
            records = map(json.loads, Path("fixtures/edits/page10.jsonl").read_text().splitlines())
            edit = next(row for row in records if row["fixture"] == fixture)
            edit["before"] = r"\texttt{H21bA}"
            edit["after"] = (r"\begin{figure}[htbp]\centering"
                             r"\includegraphics[width=.9\linewidth]{figures/large.jpg}"
                             r"\caption{河岸纹理}\end{figure}" + "\n\n" + edit["before"])
            edit_script.write_text(json.dumps(edit))
            environment["LEAF_BENCH_WAVE"] = "1"
            if "--layout" in options:
                from layout import crossed_pages, typeset
                import fitz

                before = typeset(project)
                chapter = project / edit["path"]
                chapter.write_text(chapter.read_text().replace(edit["before"], edit["after"], 1))
                after = typeset(project)
                with fitz.open(project / "main.pdf") as pdf:
                    figure_pages = [i + 1 for i, page in enumerate(pdf)
                                    if any((image["width"], image["height"]) == (3000, 2000)
                                           for image in page.get_image_info())]
                print(json.dumps(dict(before=len(before), after=len(after), figure=figure_pages,
                     changed_text_pages=[i+1 for i, page in enumerate(after)
                                         if i >= len(before) or before[i] != page],
                     crossing=crossed_pages(before, after, 10)), ensure_ascii=False))
                return
        subprocess.run(["/build/release/leaf-bench", engine, project,
                        edit_script, *options], env=environment, check=True)


if __name__ == "__main__":
    main(*sys.argv[1:])
