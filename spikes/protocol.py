"""Errors that can be reported as source diagnostics in a preview frame."""


class CompileError(Exception):
    """The source cannot be typeset. Preserve the last successful page set."""
