"""Capture before keeper creation. Decode the canonical record after timing."""
import ctypes as C
from functools import lru_cache

@lru_cache(maxsize=1)
def collector():
    # The short procfs capture completes before the Python byte census resumes.
    lib=C.PyDLL("/texpresso/r1/build/r2-kernel.so")
    return lib,C.create_string_buffer(256*1024)

def snapshot(pid):
    lib,buf=collector()
    elapsed=C.c_uint64()
    n=lib.leaf_kernel_state(pid,buf,len(buf),C.byref(elapsed))
    if n<0:raise RuntimeError("incomplete synchronized kernel state")
    return C.string_at(buf,n),elapsed.value/1e6

def decode(blob):
    fields=iter(blob[:-1].decode().split("\0"));out={}
    for key in fields:
        out[key]=(next(fields),next(fields)) if key.startswith("fd/") else next(fields)
    return out
