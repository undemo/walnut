"""Compare only named glibc and protocol identities."""
import os
import struct
from pathlib import Path


def tasks(pid):
    return len(list(Path(f"/proc/{pid}/task").iterdir()))

def fdinfo(item):
    target,info=item
    fields=dict(line.split(':',1) for line in info.splitlines())
    return target,{k:v.strip() for k,v in fields.items()}

def link(front,page,side,producer,state):
    records=[list(map(int,line.split())) for line in (front/f"{side}-{page}-channel").read_text().splitlines()]
    active=[r for r in records if r[0]]
    if len(active)!=1:return None
    _,pid,frontfd,peer,kind,queued=active[0]
    if producer!=pid or sum(r[3]==peer for r in records)!=1:return None
    binary=Path("/tmp/r3-socket-pairs").read_bytes()
    matches=[(n,e) for n,p,e in struct.iter_unpack("=QQQ",binary) if p==peer]
    if len(matches)!=1:return None
    fd,engine=matches[0]
    target,info=fdinfo(state[f"fd/{fd}"])
    if target!=f"socket:[{engine}]" or int(info["ino"])!=engine:return None
    return fd,flags_without_inode(info),peer,engine,frontfd,kind,queued

def flags_without_inode(info):
    return {k:v for k,v in info.items() if k!="ino"}

def inspect(front,page,oldpid,newpid,old,new,ka,kb,a,b):
    oldprod,ot=old
    newprod,nt=new
    oldlink=link(front,page,"O",oldprod,ka)
    newlink=link(front,page,"N",newprod,kb)
    connected=bool(oldlink and newlink and oldlink[:2]==newlink[:2] and oldlink[2]!=newlink[2]
                   and oldlink[3]!=newlink[3] and oldlink[5]==newlink[5]==1)
    logs=True
    for n in ("fd/1","fd/2"):
        x,xf=fdinfo(ka[n]);y,yf=fdinfo(kb[n])
        logs &= x==y and all(int(flags["flags"],8)&os.O_APPEND and int(flags["flags"],8)&os.O_ACCMODE==os.O_WRONLY for flags in (xf,yf))
        logs &= {k:v for k,v in xf.items() if k!="pos"}=={k:v for k,v in yf.items() if k!="pos"}
    left=a.number("r2_thread")+208;right=b.number("r2_thread")+208
    lt=int.from_bytes(a.read(left,4),"little");rt=int.from_bytes(b.read(right,4),"little")
    raddr,rsize=a.names["r1_registers"]
    baddr,bsize=b.names["r1_registers"]
    return dict(old_sp=hex(a.sp),new_sp=hex(b.sp),sp_equal=int(a.sp==b.sp),
                saved_registers_equal=int(rsize==bsize and a.read(raddr,rsize)==b.read(baddr,bsize)),
                old_producer=oldprod,new_producer=newprod,old_threads=ot,new_threads=nt,
                keeper_threads=max(tasks(oldpid),tasks(newpid)),old_tls_tid=lt,new_tls_tid=rt,
                tid_at_named_slot=int(left==right and lt==oldpid and rt==newpid),
                tid_differing_bytes=sum(x != y for x,y in zip(struct.pack("=i",lt),struct.pack("=i",rt))),
                channel_bijection=int(connected),engine_channel_fd=oldlink[0] if oldlink else -1,
                engine_type=oldlink[5] if oldlink else -1,old_front_queue=oldlink[6] if oldlink else -1,
                new_front_queue=newlink[6] if newlink else -1,append_logs_equal=int(logs))
