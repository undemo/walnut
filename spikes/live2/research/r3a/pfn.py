"""Time the PFN/byte rule on a pair of immutable benchmark snapshots."""
import ctypes as C
import os
from pathlib import Path
import time
from observe import symbols

class Mapping(C.Structure):
    _fields_=[("lo",C.c_size_t),("hi",C.c_size_t),("anonymous",C.c_uint),("private",C.c_uint),("readable",C.c_uint)]
class Mask(C.Structure):
    _fields_=[("lo",C.c_size_t),("hi",C.c_size_t)]
class Counts(C.Structure):
    _fields_=[(s,C.c_uint64) for s in ("shared","zero","candidates","bytes","unavailable","different","unread_file_guard","unread_kernel")]

def layout(text):
    ordered=[]
    for row in text.splitlines():
        extent,flags,offset,device,inode,*extra=row.split(maxsplit=5)
        name=extra[0] if extra else ""
        lo,hi=(int(n,16) for n in extent.split("-"))
        if name.endswith("/r1-xetex") and int(offset,16)==0: elf,base=name,lo
        if name=="[stack]": stack=(lo,hi)
        anon=inode=="0" and (not name or name in ("[stack]","[heap]") or name.startswith("[anon:"))
        priority=0 if name=="[heap]" else 1 if flags=="rw-p" else 2 if flags.startswith("r") else 3
        ordered.append((priority,Mapping(lo,hi,anon,flags[-1]=="p",flags[0]=="r")))
    return (Mapping*len(ordered))(*(m for _,m in sorted(ordered,key=lambda item:item[0]))),elf,base,stack

def normalizer(pid,elf,base,stack):
    names={name:(base+off,size) for off,size,name in symbols(elf)}
    with Path(f"/proc/{pid}/mem").open("rb",buffering=0) as mem:
        def number(name):
            address,size=names[name]
            return int.from_bytes(os.pread(mem.fileno(),size,address),"little")
        sp=number("r2_sync_sp");tid=number("r2_thread")+208
        if not stack[0]<=sp<stack[1] or int.from_bytes(os.pread(mem.fileno(),4,tid),"little")!=pid:
            raise ValueError("wrong fixed sync or glibc identity")
        b=number("input_stack");w=number("r2_input_width")
        return ((stack[0],sp),(tid,tid+4),(b+w*(number("input_ptr")+1),b+w*(number("stack_size")+1)))

def compare(a,b,physical,census=False):
    start=time.monotonic_ns()
    left=Path(f"/proc/{a}/maps").read_text()
    if left!=Path(f"/proc/{b}/maps").read_text():
        return {"result":0,"reason":"maps","ms":(time.monotonic_ns()-start)/1e6}
    maps,elf,base,stack=layout(left)
    masks=normalizer(a,elf,base,stack)
    if masks!=normalizer(b,elf,base,stack):
        return {"result":0,"reason":"normalization","ms":(time.monotonic_ns()-start)/1e6}
    native=(Mask*3)(*(Mask(lo,hi) for lo,hi in masks))
    c=Counts()
    lib=C.CDLL("/texpresso/r1/build/r3-pfn.so")
    t=time.monotonic_ns()
    valid=lib.leaf_pfn_pair(a,b,maps,len(maps),native,int(physical),int(census),C.byref(c))
    if valid<0:raise RuntimeError("PFN comparator I/O error")
    elapsed=time.monotonic_ns()
    return {**{k:getattr(c,k) for k,_ in c._fields_},"result":valid,
            "reason":"bytes" if c.different else "unreadable" if c.unavailable else "match",
            "native_ms":(elapsed-t)/1e6,"ms":(elapsed-start)/1e6}
