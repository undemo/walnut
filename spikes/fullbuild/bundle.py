"""Expose the image's TeX Live files through Tectonic's directory bundle."""
from collections import defaultdict
from hashlib import sha256
from pathlib import Path
import subprocess

bundle = Path("/cache/leaf-bundle")
bundle.mkdir(exist_ok=True)
files = defaultdict(list)
for root in ("/usr/share/texlive/texmf-dist", "/usr/share/texmf", "/var/lib/texmf"):
    for path in Path(root).rglob("*"):
        if path.is_file() and path.suffix not in {".fmt", ".log"}:
            files[path.name].append(path)

for name, candidates in files.items():
    if len(candidates) > 1:
        # The distribution's configured search order decides name collisions.
        continue
    (bundle / name).symlink_to(candidates[0])
duplicates = [name for name, paths in files.items() if len(paths) > 1]
for start in range(0, len(duplicates), 300):
    matches = subprocess.run(["kpsewhich", *duplicates[start:start + 300]],
                             capture_output=True, text=True, check=False)
    for match in matches.stdout.splitlines():
        path = Path(match)
        if path.is_absolute() and not (bundle / path.name).exists():
            (bundle / path.name).symlink_to(path)
(bundle / "tectonic-format-latex.tex").write_text(r"\input xelatex.ini" + "\n")
packages = subprocess.check_output(["dpkg-query", "-W"])
(bundle / "SHA256SUM").write_text(sha256(packages).hexdigest() + "\n")
