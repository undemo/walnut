"""Build a complete PDF and compare MuPDF vector renderings before rasterizing."""
import hashlib
import os
import subprocess
import tempfile
from pathlib import Path

import fitz

from format import BOUNDARY, format_source
from protocol import CompileError


BUNDLE = Path("/cache/leaf-bundle")


def tectonic(args, root):
    result = subprocess.run(["tectonic", "-b", str(BUNDLE), *args],
                            cwd=root, capture_output=True, text=True,
                            env={**os.environ, "SOURCE_DATE_EPOCH": "1704067200"})
    if result.returncode:
        raise CompileError(result.stderr[-3500:])


def format_file(prefix):
    key = hashlib.sha256((BUNDLE / "SHA256SUM").read_bytes() + prefix.encode()).hexdigest()
    cache = Path(os.environ.get("LEAF_FORMAT_DIR", "/cache/leaf-formats"))
    cache.mkdir(exist_ok=True)
    dest = cache / f"{key}.fmt"
    if not dest.exists():
        with tempfile.TemporaryDirectory(dir=cache) as tmp:
            root = Path(tmp)
            (root / "prefix.tex").write_text(prefix)
            (root / "seed.tex").write_text(format_source())
            tectonic(["--outfmt", "fmt", "seed.tex"], root)
            (root / "seed.fmt").replace(dest)
    return dest


class FullBuild:
    def __init__(self, root, tmp):
        self.rasterized = []
        self.root = root
        self.build = tmp / "build"
        self.build.mkdir()

    def update(self, path, source, pages, _visible, _publish_visible):
        self.rasterized = []
        main = (self.root / "main.tex").read_text()
        prefix, marker, body = main.partition(BOUNDARY)
        args = []
        if marker and os.environ.get("LEAF_FORMAT", "on") == "on":
            fmt = format_file(prefix)
            link = self.build / "leaf.fmt"
            link.unlink(missing_ok=True)
            link.symlink_to(fmt)
            args = ["-f", "leaf.fmt"]
        else:
            body = main
        (self.build / "main.tex").write_text(body)
        tectonic([*args, "-Z", f"search-path={self.root}", "main.tex"],
                 self.build)
        result, images = [], {}
        with fitz.open(self.build / "main.pdf") as pdf:
            for index, page in enumerate(pdf, 1):
                digest = hashlib.sha256(page.get_svg_image().encode()).hexdigest()
                if index > len(pages) or pages[index - 1]["hash"] != digest:
                    self.rasterized.append(index)
                    images[index] = page.get_pixmap().tobytes("png")
                result.append(dict(index=index, hash=digest))
        return result, images

    def close(self):
        pass
