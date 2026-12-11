"""Compare candidate ranges across two frozen keepers in bounded chunks."""
from concurrent.futures import ThreadPoolExecutor
import ctypes as C
import os
import time
from state import Range,Costs,PAGE

def ranges(image,candidates,omit,readable_only):
    spans=[]
    for m in image.maps:
        if readable_only and (not m.flags.startswith("r") or m.name.startswith("[vvar")):continue
        start=None
        for p in range(m.lo,m.hi+1):
            active=p<m.hi and p in candidates and p not in omit
            if active and start is None:start=p
            if start is not None and (not active or p-start==128):
                spans.append(Range(start*PAGE,p*PAGE,0))
                start=p if active else None
    return spans

def read_group(oldpid,newpid,group):
    native=(Range*len(group))(*group)
    costs=Costs()
    lib=C.CDLL("/texpresso/r1/build/r1-compare.so")
    if lib.leaf_compare(oldpid,newpid,native,len(group),C.byref(costs),-1):
        raise RuntimeError("comparison failed")
    return costs.bytes,not costs.unavailable and not any(costs.mismatch)

def parallel_compare(oldpid,newpid,spans,cpus):
    selected=set(sorted(cpus)[-4:])
    parts=[spans[i::len(selected)] for i in range(len(selected))]
    with ThreadPoolExecutor(max_workers=len(selected),initializer=os.sched_setaffinity,initargs=(0,selected)) as pool:
        jobs=[pool.submit(read_group,oldpid,newpid,part) for part in parts]
        results=[job.result() for job in jobs]
    return sum(n for n,_ in results),all(equal for _,equal in results)

def measure(oldpid,newpid,image,candidates,diffs,cpus):
    spans=ranges(image,candidates,diffs,True)
    start=time.monotonic_ns()
    n,equal=read_group(oldpid,newpid,spans)
    serial=(time.monotonic_ns()-start)/1e6
    start=time.monotonic_ns()
    actual,match=parallel_compare(oldpid,newpid,spans,cpus)
    parallel=(time.monotonic_ns()-start)/1e6
    if n!=actual or not (equal and match):
        raise RuntimeError("equal-range calibration failed")
    return n,serial,parallel
