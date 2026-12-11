"""Read the ELF objects and allocator layout of the stopped fixture process."""
from bisect import bisect_left
from functools import lru_cache
from pathlib import Path
import os
import re
import struct
import subprocess

PAGE=4096
# DWARF offsets of malloc_par.sbrk_base and pthread.tid in the fixture libc.
GLIBC_BUILD="fe852595553a3b82f1f3cd44f8783d5919398d90"

@lru_cache(maxsize=None)
def build_id(path):
    header=subprocess.run(["readelf","-n",path],capture_output=True,text=True).stdout
    result=re.search(r"Build ID: ([0-9a-f]+)",header)
    return result[1] if result else ""

@lru_cache(maxsize=None)
def symbols(path):
    build=build_id(path)
    debug=Path("/usr/lib/debug/.build-id")/build[:2]/(build[2:]+".debug") if build else None
    source=str(debug) if debug and debug.exists() else path
    result=subprocess.run(["nm","-S","-n","--defined-only",source],capture_output=True,text=True)
    out=[]
    for line in result.stdout.splitlines():
        fields=line.split(None,3)
        if len(fields)==4 and fields[2] in "bBdDsSrRvV":
            out.append((int(fields[0],16),int(fields[1],16),fields[3]))
    return out

@lru_cache(maxsize=None)
def elf_slots(path):
    result=subprocess.run(["readelf","-SW",path],capture_output=True,text=True)
    segments=[]
    for line in result.stdout.splitlines():
        match=re.match(r"\s*\[\s*\d+\]\s+(\S+)\s+\S+\s+([0-9a-f]+)\s+[0-9a-f]+\s+([0-9a-f]+)",line)
        if match: segments.append((int(match[2],16),int(match[3],16),match[1],"section"))
    relocations=subprocess.run(["readelf","-Wr",path],capture_output=True,text=True)
    for line in relocations.stdout.splitlines():
        fields=line.split()
        if len(fields)>=5 and fields[2] in ("R_AARCH64_JUMP_SLOT","R_AARCH64_GLOB_DAT"):
            segments.append((int(fields[0],16),8,fields[4],"relocation"))
    return segments

class View:
    def __init__(self,pid,image,pages):
        self.mem=os.open(f"/proc/{pid}/mem",os.O_RDONLY)
        self.pages=sorted(pages)
        self.sections={p:[] for p in pages}
        self.names={}
        self.cache={}
        bases={}
        for line in image.text.splitlines():
            addr,_,off,_,_,*name=line.split(maxsplit=5)
            if name and name[0].startswith("/") and off=="00000000":
                bases.setdefault(name[0],int(addr.split("-")[0],16))
        self.stack=None
        self.heaps=[]
        self.malloc_params=None
        for m in image.maps:
            if m.name=="[stack]": self.stack=m
            if m.name=="[heap]": self.heaps.append(m)
            self.mark(m.lo*PAGE,m.hi*PAGE,0,m.name or "anonymous","unattributed")
        for path,base in bases.items():
            if not Path(path).is_file(): continue
            engine=path.endswith("/r1-xetex")
            if engine:
                for offset,size,name,kind in elf_slots(path):
                    self.mark(base+offset,base+offset+size,1 if kind=="section" else 3,"ELF:"+name,kind)
            for offset,size,name in symbols(path):
                addr=base+offset
                if engine: self.names[name]=(addr,size)
                if Path(path).name=="libc.so.6" and name=="mp_" and build_id(path)==GLIBC_BUILD: self.malloc_params=addr
                if size:
                    self.mark(addr,addr+size,3,Path(path).name+":"+name,"object")
        self.sp=self.number("r2_sync_sp")
        if self.stack and self.stack.lo*PAGE<self.sp<self.stack.hi*PAGE:
            self.mark(self.stack.lo*PAGE,self.sp,4,"stack:below_sync_sp","inactive")
            self.mark(self.sp,self.stack.hi*PAGE,4,"stack:active","live")
        self.tex={}
        arrays=(("buffer",4,"buf_size",1),("save_stack",8,"save_size",1),("input_stack",self.number("r2_input_width"),"stack_size",1),
                ("nest",self.number("r2_nest_width"),"nest_size",1),("param_stack",4,"param_size",1),("str_pool",2,"pool_size",0),
                ("str_start",4,"max_strings",0),("font_info",8,"font_mem_size",0),("eqtb",8,"eqtb_top",1),
                ("mem",8,"mem_end",1),("native_text",2,"native_text_size",0),("dvi_buf",1,"dvi_buf_size",0))
        def add(name,lo,hi,priority,state):
            self.mark(lo,hi,priority,"TeX:"+name,state)
        for name,width,count,pad in arrays:
            if name not in self.names or count not in self.names: continue
            base=self.number(name)
            limit=(self.number(count)+pad)*width
            if not base or limit<=0: continue
            self.tex[name]=(base,limit,width)
            add(name,base,base+limit,5,"allocated")
        for name,pointer in (("save_stack","save_ptr"),("input_stack","input_ptr"),("nest","nest_ptr"),
                             ("param_stack","param_ptr"),("str_pool","pool_ptr"),("font_info","fmem_ptr")):
            if name in self.tex:
                base,length,n=self.tex[name]
                split=min(length,n*self.number(pointer))
                add(name,base,base+split,6,"live-prefix")
                add(name,base+split,base+length,6,"beyond-pointer")
                if name=="input_stack":
                    add(name,base+min(length,split+n),base+length,7,"above-next-slot")
        if "buffer" in self.tex:
            base,sz,n=self.tex["buffer"]
            limit=max(self.number("last"),self.number("first"),self.u32(self.names["cur_input"][0]+12)+1)
            depth=self.number("input_ptr")
            for i in range(depth):
                limit=max(limit,self.u32(self.number("input_stack")+self.number("r2_input_width")*i+12)+1)
            add("buffer",base,base+min(sz,limit*n),6,"within-input-bounds")
            add("buffer",base+min(sz,limit*n),base+sz,6,"beyond-all-input-bounds")
        if "mem" in self.tex:
            base,length,n=self.tex["mem"]
            size=self.number("lo_mem_max")
            index=self.number("rover")
            seen=set()
            while 0<index<size and index not in seen:
                seen.add(index)
                addr=base+index*n
                # b32.s0 is the low half on little-endian XeTeX.
                words=self.u32(addr)
                if words<2 or index+words>size+1: break
                add("mem",addr,addr+2*n,7,"free-node-links")
                add("mem",addr+2*n,addr+words*n,7,"free-node-body")
                index=self.u32(addr+n+4)
            add("mem",base+(size+1)*n,base+self.number("hi_mem_min")*n,7,"between-arenas")
            index=self.number("avail")
            seen=set()
            while 0<index<length//n and index not in seen:
                seen.add(index)
                addr=base+index*n
                add("mem",addr,addr+n,7,"avail-node")
                index=self.u32(addr+4)
        for name,length in (("texpresso","r2_protocol_bytes"),):
            if name in self.names and length in self.names:
                base=self.number(name)
                self.mark(base,base+self.number(length),5,name+":txp_client","protocol")
        self.chunks=self.walk_heap()
        if "r2_thread" in self.names and self.malloc_params is not None:
            where=self.number("r2_thread")
            self.mark(where+208,where+212,8,"glibc:pthread.tid","kernel-thread-id")
        if "r2_frame" in self.names:
            fp=self.number("r2_frame")
            self.mark(fp,fp+16,5,"stack:r1_ship.frame_record","saved-FP-and-LR")
        if "r2_rseq" in self.names:
            where=self.number("r2_rseq")
            for offset,label in [(0,"cpu_id_start"),(4,"cpu_id"),(20,"node_id"),(24,"mm_cid")]:
                self.mark(where+offset,where+offset+4,8,"rseq:"+label,"kernel-scheduling")
        if "texpresso" in self.names:
            ptr=self.number("texpresso")
            for lo,hi,field in [(0,8,"file"),(8,12,"generation"),(12,16,"seen_pos"),(16,20,"seen_file"),(20,24,"append_file"),(24,28,"append_len"),(28,4124,"append_buf"),(4124,4128,"stdout_len"),(4128,8224,"stdout_buf")]:
                self.mark(ptr+lo,ptr+hi,7,"txp_client."+field,"protocol")
        if "r1_inputs" in self.names:
            address,length=self.names["r1_inputs"]
            slots=os.pread(self.mem,length,address)
            for (ptr,) in struct.iter_unpack("=Q",slots):
                if not ptr:continue
                for lo,hi,field in ((0,4,"id"),(8,12,"file_size"),(12,16,"file_pos"),(16,20,"generation"),(20,24,"buf_pos"),(24,28,"buf_len"),(28,1052,"buffer")):
                    self.mark(ptr+lo,ptr+hi,7,"txp_input."+field,"managed-input")
        self.cache.clear()

    def mark(self,start,end,priority,symbol,state):
        if end<=start: return
        i=bisect_left(self.pages,start//PAGE)
        while i<len(self.pages) and self.pages[i]*PAGE<end:
            p=self.pages[i]
            self.sections[p].append((max(0,start-p*PAGE),min(PAGE,end-p*PAGE),priority,symbol,state))
            i+=1

    def read(self,address,n):
        block=address&~65535
        if block not in self.cache:
            try: self.cache[block]=os.pread(self.mem,65536,block)
            except OSError: self.cache[block]=b""
        data=self.cache[block][address-block:address-block+n]
        return data if len(data)==n else os.pread(self.mem,n,address)

    def u32(self,addr):
        return int.from_bytes(self.read(addr,4),"little")

    def number(self,name):
        addr,n=self.names[name]
        return int.from_bytes(self.read(addr,n),"little")

    def walk_heap(self):
        if not self.heaps or self.malloc_params is None: return 0
        start=int.from_bytes(self.read(self.malloc_params+96,8),"little")
        if not any(m.lo*PAGE<=start<m.hi*PAGE for m in self.heaps):return 0
        end=max(m.hi*PAGE for m in self.heaps)
        addr=(start+15)&~15
        count=0
        while addr+16<=end:
            size=int.from_bytes(self.read(addr+8,8),"little")&~7
            if size<32 or size%16 or addr+size>end: break
            nxt=addr+size
            self.mark(addr,addr+8,2,"glibc:prev_size","prior-payload-or-size")
            self.mark(addr+8,addr+16,2,"glibc:chunk-size","metadata")
            if nxt+16>end:
                self.mark(addr+16,nxt,2,"glibc:top","reserve")
            else:
                used=self.read(nxt+8,1)[0]&1
                if used: self.mark(addr+16,nxt,2,"glibc:allocated","in-use")
                else:
                    self.mark(addr+16,min(nxt,addr+48),2,"glibc:free-list-links","metadata")
                    self.mark(min(nxt,addr+48),nxt,2,"glibc:free","free-payload")
            count+=1
            addr=nxt
        return count

    def segments(self,page):
        parts=self.sections[page]
        cuts=sorted({x for part in parts for x in part[:2]})
        for left,right in zip(cuts,cuts[1:]):
            candidates=[p for p in parts if p[0]<=left and right<=p[1]]
            if candidates:
                _,_,_,name,state=max(candidates,key=lambda p:p[2])
                yield left,right,name,state
    def close(self):
        os.close(self.mem)
