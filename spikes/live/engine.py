"""Bridge the patched TeXpresso editor stream to completed page sets."""
import base64
import hashlib
import json
import os
import signal
import subprocess

from format import tex_root
from protocol import CompileError


class Live:
    def __init__(self, root, tmp):
        self.rasterized = []
        self.root = root
        self.images = tmp / "pages"
        self.images.mkdir()
        self.process = None
        self.output_lines = []
        self.log = (tmp / "texpresso.stderr").open("w+")

    def update(self, path, source, pages, visible, publish_visible):
        if self.process is None:
            self.process = subprocess.Popen(
                ["/texpresso/source/build/texpresso", "-texlive", "-json",
                 "-lines", "main.tex"], cwd=self.root, stdin=subprocess.PIPE,
                stdout=subprocess.PIPE, stderr=self.log, start_new_session=True,
                env={**os.environ, "TEXMFCNF": str(tex_root()), "LEAF_EXPORT_DIR": str(self.images),
                     "LEAF_VISIBLE_PAGE": str(visible or 0), "SDL_VIDEODRIVER": "dummy"})
        else:
            encoded = base64.b64encode(source.encode()).decode()
            cmd = ["open-base64", str(path.relative_to(self.root)), encoded, visible or 0]
            self.process.stdin.write(json.dumps(cmd).encode() + b"\n")
            self.process.stdin.flush()
        for line in self.process.stdout:
            msg = json.loads(line)
            if msg[:2] == ["append-lines", "out"]:
                self.output_lines.extend(msg[2:])
            elif msg[:2] == ["truncate-lines", "out"]:
                del self.output_lines[msg[2]:]
            if msg[0] == "leaf-visible":
                publish_visible(msg[1], (self.images / "visible.png").read_bytes())
            if msg[0] == "leaf-frame":
                errors = [s.strip() for s in self.output_lines if s.lstrip().startswith("!")]
                self.rasterized = list(range(msg[1] + 1, msg[2] + 1))
                if errors or msg[2] == 0:
                    raise CompileError(" ".join(errors) or "TeXpresso produced no pages")
                return self.read_pages(msg[1], msg[2], pages)
        self.log.seek(0)
        raise RuntimeError(self.log.read()[-3000:])

    def read_pages(self, first, count, previous):
        pages = previous[:first]
        images = {}
        for index in range(len(pages) + 1, count + 1):
            data = (self.images / f"page-{index}.png").read_bytes()
            digest = hashlib.sha256(data).hexdigest()
            if index > len(previous) or digest != previous[index - 1]['hash']:
                images[index] = data
            pages.append(dict(index=index, hash=digest))
        return pages, images

    def close(self):
        if self.process:
            try:
                os.killpg(self.process.pid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            self.process.wait()
        self.log.close()
