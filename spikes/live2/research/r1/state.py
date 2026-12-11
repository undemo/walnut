"""Interval bitmaps over VMAs in the two benchmark children. PFNs stay in memory."""
from array import array
import ctypes as C
from dataclasses import dataclass
import os
from pathlib import Path
import subprocess

PAGE = os.sysconf("SC_PAGE_SIZE")
PRESENT, SWAPPED, EXCLUSIVE, PFN = 1 << 63, 1 << 62, 1 << 56, (1 << 55) - 1
REGIONS = ("brk", "anonymous", "stack", "file", "other")


@dataclass
class Mapping:
    lo: int
    hi: int
    flags: str
    name: str
    words: array


class Image:
    def __init__(self, pid):
        proc = Path(f"/proc/{pid}")
        self.text = (proc / "maps").read_text()
        self.maps = []
        self.candidates = set()
        self.pfns = {}
        with (proc / "pagemap").open("rb", buffering=0) as pm:
            for line in self.text.splitlines():
                addresses, flags, _, _, _, *names = line.split(maxsplit=5)
                lo, hi = (int(x, 16) // PAGE for x in addresses.split("-"))
                name = names[0] if names else ""
                words = array("Q")
                words.frombytes(os.pread(pm.fileno(), (hi-lo)*8, lo*8))
                self.maps.append(Mapping(lo, hi, flags, name, words))
                unsupported = flags != "rw-p" or name.startswith("/")
                for i, bits in enumerate(words, lo):
                    if unsupported or not bits & PRESENT or bits & (SWAPPED | EXCLUSIVE):
                        self.candidates.add(i)
                    if bits & PRESENT:
                        self.pfns[i] = bits & PFN

    def audited(self, records):
        all_pages = False
        intervals = []
        for _, call, args in records:
            a, length, third, flags, dest, _ = args
            if call in ("madvise","mprotect","munmap","remap_file_pages"):
                intervals.append((a,length))
            elif call == "mmap" and flags & (0x10 | 0x100000):
                intervals.append((a,length))
            elif call == "mremap" and flags & 2:
                intervals.extend(((a,length),(dest,third)))
            elif call == "brk":
                for m in self.maps:
                    if m.name == "[heap]":
                        # brk(0) queries only. A failed request may lie outside the VMA.
                        if a: intervals.append((m.lo*PAGE, max(m.hi*PAGE, a)-m.lo*PAGE))
            else:
                all_pages = True
        if all_pages:
            return {i for m in self.maps for i in range(m.lo,m.hi)}
        result=set()
        for address, size in intervals:
            start, end = address//PAGE, (address+size+PAGE-1)//PAGE
            for m in self.maps:
                result.update(range(max(m.lo,start),min(m.hi,end)))
        return result


class Range(C.Structure):
    _fields_ = [("lo",C.c_size_t),("hi",C.c_size_t),("category",C.c_uint)]


class Costs(C.Structure):
    _fields_ = [("bytes",C.c_uint64),("unavailable",C.c_uint64),("mismatch",C.c_uint64*5),("ns",C.c_uint64),("first_reject_ns",C.c_uint64)]


def compare(oldpid, newpid, old, new, candidates, detail_fd=-1):
    # Map mismatches reject publication. Compare common ranges diagnostically too.
    active = set(candidates)
    mapped = {i for m in new.maps for i in range(m.lo,m.hi)}
    spans=[]
    for m in old.maps:
        region = 0 if m.name=="[heap]" else 1 if not m.name else 2 if m.name=="[stack]" else 3 if m.name.startswith("/") else 4
        first=None
        for i in range(m.lo,m.hi+1):
            keep = i<m.hi and i in mapped and i in active
            if keep and first is None: first=i
            if not keep and first is not None:
                spans.append(Range(first*PAGE,i*PAGE,region)); first=None
    costs=Costs()
    lib=C.CDLL("/texpresso/r1/build/r1-compare.so")
    native=(Range*len(spans))(*spans)
    if lib.leaf_compare(oldpid,newpid,native,len(native),C.byref(costs),detail_fd):
        raise RuntimeError("byte comparison allocation failed")
    return costs


def pss(pid):
    try:
        lines=Path(f"/proc/{pid}/smaps_rollup").read_text().splitlines()
        return next((int(row.split()[1]) for row in lines if row.startswith("Pss:")),0)
    except (FileNotFoundError, ProcessLookupError):
        return 0


def group_pss(pid):
    group=os.getpgid(pid)
    members=[]
    for path in Path("/proc").glob("[0-9]*"):
        try:
            if os.getpgid(int(path.name))==group: members.append(int(path.name))
        except ProcessLookupError:
            pass
    return sum(pss(p) for p in members)
