"""Prepare the long survey in a private directory for one benchmark run."""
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
        subprocess.run(["/build/release/leaf-bench", engine, project,
                        Path("fixtures/edits") / f"{script}.jsonl", *options], check=True)


if __name__ == "__main__":
    main(*sys.argv[1:])
