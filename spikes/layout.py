"""Locate edit anchors in physical PDF pages and test the insertion fixtures."""
import bisect
import json
import re
import shutil
import subprocess
import tempfile
import unicodedata
from pathlib import Path

import fitz

from bench import long_survey
from format import tex_root


def normalize(text):
    text = unicodedata.normalize("NFKC", text)
    return re.sub(r"[\s\-\u00ad]", "", text)


def typeset(project):
    subprocess.run(["tectonic", "-b", str(tex_root()), "main.tex"],
                   cwd=project, capture_output=True, check=True)
    with fitz.open(project / "main.pdf") as pdf:
        return [page.get_text().splitlines() for page in pdf]


def searchable(pages):
    text = ""
    starts = []
    page_ends = []
    for page in pages:
        for line in page:
            starts.append(len(text))
            text += normalize(line)
        page_ends.append(len(text))
    return text, starts, page_ends


def locate(text, edit):
    phrase = normalize(edit["anchor"])
    hits = [match.start() for match in re.finditer(re.escape(phrase), text)]
    return hits[edit["occurrence"] - 1], len(phrase)


def crossed_pages(baseline, modified, first_page):
    # Require the same run of visible characters on a different physical page.
    old = ["".join(map(normalize, lines)) for lines in baseline]
    new = ["".join(map(normalize, lines)) for lines in modified]
    for p in range(first_page - 1, len(old)):
        for line in baseline[p]:
            line = normalize(line)
            for start in range(0, len(line) - 11, 4):
                fragment = line[start:start + 12]
                if p < len(new) and fragment in new[p]:
                    continue
                if (p + 1 < len(new) and fragment in new[p + 1]
                        and (p + 1 == len(old) or fragment not in old[p + 1])):
                    return [p + 1, p + 2, fragment]
    return []


def check_insert(project, baseline, edit):
    path = project / edit["path"]
    original = path.read_text()
    if original.count(edit["before"]) != 1:
        raise ValueError(f"ambiguous edit in {path}")
    try:
        path.write_text(original.replace(edit["before"], edit["after"]))
        modified = typeset(project)
    finally:
        path.write_text(original)

    # Compare line starts in the unchanged text immediately AFTER the insertion.
    text, starts, ends = searchable(baseline)
    new_text, new_starts, _ = searchable(modified)
    pos, length = locate(text, edit)
    new_pos, _ = locate(new_text, edit)
    page = bisect.bisect_right(ends, pos) + 1
    if page != edit["page"]:
        raise ValueError(f'{edit["anchor"]} landed on {page}')
    pos += length
    new_pos += length
    clause = normalize(edit["after"][len(edit["before"]):])
    if not new_text.startswith(clause, new_pos):
        raise ValueError(f"inserted clause missing at {new_pos}")
    new_pos += len(clause)
    old_breaks = {s - pos for s in starts if pos < s < pos + 180}
    new_breaks = {s - new_pos for s in new_starts if new_pos < s < new_pos + 180}
    witnesses = sorted(k for k in old_breaks ^ new_breaks
                       if text[pos:pos + k + 8] == new_text[new_pos:new_pos + k + 8])
    if not witnesses:
        raise ValueError(f'no changed line break after {edit["anchor"]}')
    return {"anchor": edit["anchor"], "page": page, "changed_break_offset": witnesses[0],
            "page_crossing": crossed_pages(baseline, modified, page)}


def main():
    directory = Path("out/layout")
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as tmp:
        for name in ("zh-thesis", "en-ieee", "zh-long"):
            project = Path(tmp) / name
            if name == "zh-long":
                long_survey(project)
            else:
                shutil.copytree(Path("fixtures") / name, project)
            baseline = typeset(project)
            density = [(len(re.findall(r"[\u3400-\u9fff]", "".join(page))) if name != "en-ieee"
                        else len(" ".join(page).split())) for page in baseline]
            results = {}
            for script in sorted(Path("fixtures/edits").glob("*-insert.jsonl")):
                for edit in map(json.loads, script.read_text().splitlines()):
                    if edit["fixture"] == name:
                        results[script.stem] = check_insert(project, baseline, edit)
            if not any(result["page_crossing"] for result in results.values()):
                raise ValueError(f"{name}: no insertion crossed a page boundary")
            data = {"pages": len(baseline), "density": density, "edits": results}
            (directory / f"{name}.json").write_text(json.dumps(data, ensure_ascii=False, indent=2)+"\n")
            print(name, data, flush=True)


if __name__ == "__main__":
    main()
