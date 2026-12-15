"""A fixture opts in to dumping its font-independent preamble prefix."""
import json
import os
from pathlib import Path


def tex_root():
    if root := os.environ.get("LEAF_TEX_VIEW"):
        return Path(root)
    cache = Path(os.environ.get("XDG_CACHE_HOME", "/cache")) / "walnut-tex/2026"
    return cache / json.loads((cache / "current.json").read_text())["view"]


BOUNDARY = "% leaf-format-boundary\n"


def format_source(initializer="xelatex.ini"):
    # Restore INITEX catcodes before LaTeX performs its bootstrap check.
    return (r"""\catcode123=1 \catcode125=2
\let\originaldump\dump
\def\dump{\input prefix.tex \originaldump}
\catcode123=12 \catcode125=12
""" + "\\input " + initializer + "\n")
