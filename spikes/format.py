"""A fixture opts in to dumping its font-independent preamble prefix."""
BOUNDARY = "% leaf-format-boundary\n"


def format_source(initializer="xelatex.ini"):
    # Restore INITEX catcodes before LaTeX performs its bootstrap check.
    return (r"""\catcode123=1 \catcode125=2
\let\originaldump\dump
\def\dump{\input prefix.tex \originaldump}
\catcode123=12 \catcode125=12
""" + "\\input " + initializer + "\n")
