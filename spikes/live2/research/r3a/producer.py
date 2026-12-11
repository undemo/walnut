"""Compare the typesetting processes at shipout, before libc's fork child handlers run."""
from hashlib import sha256
import os
from pathlib import Path
import tempfile
from observe import symbols

BLOCK = 65536


class ProducerCopies:
    def __init__(self):
        self.archive = tempfile.TemporaryFile()
        self.blocks = {}
        self.old = {}
        self.results = {}

    def intern(self, data):
        key = sha256(data).digest()
        for pos in self.blocks.get(key, ()):
            if os.pread(self.archive.fileno(), len(data), pos) == data:
                return pos
        pos = self.archive.seek(0, os.SEEK_END)
        self.archive.write(data)
        self.archive.flush()
        self.blocks.setdefault(key, []).append(pos)
        return pos

    def capture(self, phase, page, pid, image):
        base, executable = next((m.lo*4096, m.name) for m in image.maps if m.name.endswith("/r1-xetex"))
        names = {n:(base+offset,size) for offset,size,n in symbols(executable)}
        cells = {}
        with Path(f"/proc/{pid}/mem").open("rb", buffering=0) as mem:
            def number(name):
                addr, n = names[name]
                return int.from_bytes(os.pread(mem.fileno(),n,addr),"little")

            sp = number("r2_sync_sp")
            tid = number("r2_thread")+208
            actual = int.from_bytes(os.pread(mem.fileno(), 4, tid), "little")
            if actual != pid:
                raise ValueError("producer identity does not match its named TLS slot")
            tail = number("input_stack")
            width = number("r2_input_width")
            exclusions = [(tid,tid+4),
                          (tail+(number("input_ptr")+1)*width,tail+(number("stack_size")+1)*width)]
            stack = next(m for m in image.maps if m.name == "[stack]")
            if not stack.lo*4096 <= sp < stack.hi*4096:
                raise ValueError("synchronization SP outside the stack")
            exclusions.append((stack.lo*4096,sp))
            # Read private writable storage of the running producer. Read-only
            # regions are separately compared in the two immutable keepers.
            for m in image.maps:
                if m.flags != "rw-p":
                    continue
                for addr in range(m.lo*4096,m.hi*4096,BLOCK):
                    size = min(BLOCK,m.hi*4096-addr)
                    value = os.pread(mem.fileno(),size,addr)
                    if len(value) != size:
                        raise ValueError("short read of producer memory")
                    for lo,hi in exclusions:
                        left,right = max(addr,lo)-addr,min(addr+size,hi)-addr
                        if left < right:
                            value = value[:left]+bytes(right-left)+value[right:]
                    if phase == "O":
                        cells[addr] = (self.intern(value),size)
                    elif page in self.old:
                        old = self.old[page][1].get(addr)
                        if old is None or old[1] != size:
                            cells[addr] = ("mapping",size)
                            continue
                        previous = os.pread(self.archive.fileno(),size,old[0])
                        if value != previous:
                            diff = [i for i,(a,b) in enumerate(zip(previous,value)) if a!=b]
                            cells[addr] = (m.name or "anonymous",len(diff),addr+diff[0])
        if phase == "O":
            self.old[page] = (exclusions,cells,image.text)
        elif phase == "N" and page in self.old:
            old_ranges, old_cells, old_maps = self.old.pop(page)
            self.results[page] = (old_ranges == exclusions and old_maps == image.text, cells, len(old_cells))
