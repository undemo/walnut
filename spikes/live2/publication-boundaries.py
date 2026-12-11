"""Verify the page sequence presented across a late error and a page break."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unicodedata


def normalize(text):
    return "".join(unicodedata.normalize("NFKC", text).split())


def run(root, project, edit, probe, tag):
    scenario = root / f"{tag}.jsonl"
    scenario.write_text(json.dumps(dict(fixture=project.name, **edit)))
    env = dict(os.environ, LEAF_TEXPRESSO="/texpresso/image-profile/build/texpresso",
               LEAF_BENCH_TEXT_DIR=str(probe), LEAF_BENCH_PAGE_MANIFEST="1")
    log = subprocess.run(["/build/release/leaf-bench", "live2", project, scenario],
                         capture_output=True, text=True, env=env)
    if log.returncode:
        raise RuntimeError(log.stdout[-3000:] + log.stderr)
    rows = [json.loads(s.removeprefix("page_manifest=")) for s in log.stdout.splitlines()
            if s.startswith("page_manifest=")]
    assert len(rows) == 2 and rows[0]["edited"] and not rows[1]["edited"]
    return rows


def main():
    tiny = r"""\documentclass{article}
\def\state{A}
\begin{document}
First \state.\newpage
Second.\newpage
\def\bad{B}\ifx\state\bad\errmessage{Late marker}\fi
Third.
\end{document}
"""
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        texts = root / "texts"
        texts.mkdir()
        for cross in (False, True):
            if cross:
                project = Path(shutil.copytree("fixtures/zh-thesis", root / "cross"))
                edit = json.loads(Path("fixtures/edits/page10-cross-insert.jsonl").read_text())
                edit.pop("fixture")
                edit["after"] += r"\global\leafchangedtrue{}"
                hook = (r"\newif\ifleafchanged" + "\n"
                        + r"\AddToHook{shipout/before}{\ifleafchanged\ifnum\value{page}=11 "
                        + r"\errmessage{Late marker}\fi\fi}" + "\n")
                master = project / "main.tex"
                master.write_text(master.read_text().replace(r"\begin{document}", hook + r"\begin{document}"))
            else:
                project = root / "late"
                project.mkdir()
                master = project / "main.tex"
                master.write_text(tiny)
                edit = dict(path="main.tex", before=r"\def\state{A}", after=r"\def\state{B}", page=1)
            edit["error"] = True
            edit["must_change"] = []
            mixed, old = run(root, project, edit, texts, "invalid")
            master.write_text(master.read_text().replace(r"\errmessage{Late marker}", r"\relax"))
            edit["error"] = False
            new, pristine = run(root, project, edit, texts, "control")
            assert pristine["pages"] == old["pages"]
            assert mixed["diagnostics"] and not new["diagnostics"]
            assert mixed["changed"] == mixed["published"] == [edit["page"]]
            boundary = edit["page"]
            assert mixed["pages"] == new["pages"][:boundary] + old["pages"][boundary:]
            def page(row, i):
                return normalize((texts / (row["pages"][i-1] + ".txt")).read_text())
            proof = {}
            if cross:
                # A sequence moves from the old end of page 10 into the new
                # beginning of page 11. Search the native display-list text.
                old_page = page(old, boundary)
                for i in range(len(old_page) - 12, -1, -1):
                    span = old_page[i:i+12]
                    if (span in page(new, boundary+1) and span not in page(new, boundary)
                            and span not in page(old, boundary+1)):
                        proof = dict(fragment=span, old=10, repaired=11,
                                     occurrences_in_mixed_pair=(page(mixed,10)+page(mixed,11)).count(span))
                        break
                if not proof:
                    def glyphs(row, i):
                        return (texts / (row["pages"][i-1] + ".glyphs")).read_text().splitlines()
                    a, b = glyphs(old,10), glyphs(old,11)
                    c, d = glyphs(new,10), glyphs(new,11)
                    for length in range(16, 0, -1):
                        def spans(items):
                            return {tuple(items[i:i+length]) for i in range(len(items)-length+1)}
                        lost = (spans(a) & spans(d)) - spans(c) - spans(b)
                        if lost:
                            proof = dict(glyph_run=list(min(lost)), run_length=length,
                                         old=10, repaired=11, occurrences_in_mixed_pair=0)
                            break
                    if not proof:
                        print(json.dumps(dict(text_tail=old_page[-200:], new_tail=page(new,10)[-200:],
                            glyph_counts=list(map(len,[a,b,c,d]))),ensure_ascii=False))
                assert proof and proof["occurrences_in_mixed_pair"] == 0, "no native layout witness"
            else:
                assert old["pages"][1:] == mixed["pages"][1:] == new["pages"][1:]
                assert page(old, 2) == page(mixed, 2) == page(new, 2)
                assert page(old, 3) == page(mixed, 3) == page(new, 3)
                proof = dict(unchanged_tail=[2,3])
            print(json.dumps(dict(case=project.name, changed=mixed["changed"],
                                  published=mixed["published"], diagnostics=mixed["diagnostics"],
                                  fresh_checks=4, verified_pages=4*len(old["pages"]),
                                  boundary=proof), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
