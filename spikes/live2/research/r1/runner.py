"""Compare only immutable siblings produced by this in-container fixture."""
from array import array
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
import csv
import ctypes
import json
import os
from pathlib import Path
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import threading
import time

sys.path.insert(0,str(Path("spikes").resolve()))
from bench import long_survey
from state import Image, PAGE, REGIONS, compare, group_pss, pss

ROOT=Path("/texpresso/r1/build")
TUNABLES="glibc.malloc.trim_threshold=2147483647:glibc.malloc.top_pad=16777216:glibc.malloc.mmap_max=0"


def serve_socket(name):
    path=Path("/tmp")/name
    path.unlink(missing_ok=True)
    server=socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
    server.bind(str(path))
    server.listen()
    server.settimeout(0.1)
    return server


class Audit:
    def __init__(self, tmp):
        self.server=serve_socket("r1-audit")
        self.done=threading.Event()
        self.log=(tmp/"audit.log").open("w")
        self.reader=(tmp/"audit.log").open()
        self.pending=defaultdict(list)
        self.totals=Counter()
        self.identity_calls=[]
        self.unsafe=False
        self.roots=set()
        self.origin={}
        self.workers=[]
        self.thread=threading.Thread(target=self.listen)
        self.thread.start()

    def listen(self):
        while not self.done.is_set():
            try: conn,_=self.server.accept()
            except TimeoutError: continue
            with conn:
                msg, ancillary, _, _=conn.recvmsg(1,socket.CMSG_SPACE(4))
                if not msg:
                    self.unsafe=True
                    continue
                assert msg==b"L"
                credentials=array("i")
                credentials.frombytes(conn.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
                self.roots.add(credentials[0])
                fd=array("i")
                fd.frombytes(ancillary[0][2][:4])
                worker=subprocess.Popen([ROOT/"r1-broker"],stdin=fd[0],stdout=self.log)
                self.workers.append(worker)
                os.close(fd[0])

    def take(self,pid):
        for line in self.reader:
            number,tgid,parent,task,call,*args=line.split()
            self.origin[int(number)]=(int(tgid),int(parent),task)
            if call.startswith(("identity.","logfd.")):
                self.identity_calls.append((int(number),call,int(args[0])))
                continue
            self.pending[int(number)].append((int(number),call,tuple(map(int,args))))
            self.totals[call]+=1
            if call in ("unsupported","process_vm_writev","shmat","shmdt"): self.unsafe=True
        return self.pending.pop(pid,[])

    def baseline_helpers(self, seen):
        retired=[]
        for pid in self.pending:
            if Path(f"/proc/{pid}").exists() or pid in seen: continue
            parent=pid
            history=set()
            while parent not in history and parent in self.origin:
                history.add(parent)
                parent=self.origin[parent][1]
                if parent in seen or parent in self.roots:
                    retired.append(pid)
                    break
        for pid in retired: del self.pending[pid]
        # Events preceding the common snapshot are shared history. Preserve
        # unattributed processes so that finish() can reject the session.
        for pid in seen:
            self.pending.pop(pid, None)
        return [(pid,self.origin[pid][2]) for pid in retired]

    def close(self):
        self.done.set(); self.thread.join(); self.server.close()
        for worker in self.workers:
            worker.terminate(); worker.wait()
        self.reader.close(); self.log.close()


def terminate(pid):
    try: os.kill(pid,signal.SIGKILL)
    except ProcessLookupError: pass


class CompareSession:
    def __init__(self, tmp, target):
        self.target=target
        self.ack_read,self.ack_write=os.pipe()
        self.detail=None
        if os.getenv("LEAF_R2_OUT"):
            sys.path.insert(0,str(Path(__file__).resolve().parent.parent/"r2"))
            from detail import Detail
            self.detail=Detail(Path(os.environ["LEAF_R2_OUT"]))
        self.audit=Audit(tmp)
        if self.detail and os.getenv("LEAF_R3_AUDIT"):
            self.detail.front=tmp/"front"
            self.audit_start=None
        self.socket=serve_socket("r1-events")
        self.done=threading.Event()
        self.compare_cpu=max(os.sched_getaffinity(0))
        self.pool=ThreadPoolExecutor(max_workers=1,initializer=os.sched_setaffinity,initargs=(0,{self.compare_cpu}))
        self.jobs=[]
        self.chains={}
        self.snapshots={}
        self.forks={}
        self.expected_forks=Counter()
        self.unexpected_forks=0
        self.seen=set()
        self.base=None
        self.rootpid=None
        self.same_root=True
        self.rows=[]
        self.vvar_pages={}
        self.pss_peak=0
        self.old_pss=0
        self.supervisor_peak=0
        self.cold_helpers=[]
        self.before_pss=0
        self.evicted=0
        self.unknown=False
        self.old_calls={}
        self.hold_ms=0
        self.errors=[]
        self.ship_calls={}
        self.thread=threading.Thread(target=self.loop)
        self.thread.start()

    def loop(self):
        while not self.done.is_set():
            try: con,_=self.socket.accept()
            except TimeoutError: continue
            with con:
                msg=con.recv(256)
                if not msg: continue
                if self.detail and len(msg)==24 and msg[1]==0:
                    event,_,pid,parent,page,keeper=struct.unpack("=6i",msg)
                    tag=chr(event)
                    if os.getenv("LEAF_R3_AUDIT"):
                        queues=(pid,parent)
                        pid,_,_=struct.unpack("=3i",con.getsockopt(socket.SOL_SOCKET,socket.SO_PEERCRED,12))
                        parent=int(next(s.split()[1] for s in Path(f"/proc/{pid}/status").read_text().splitlines() if s.startswith("PPid:")))
                        if tag=="H":
                            os.kill(pid,signal.SIGSTOP)
                            con.sendall(b"1")
                            continue
                    marker=Path("/tmp/r1-phase")
                    phase=marker.read_text() if marker.exists() else "-"
                    if os.getenv("LEAF_R3_AUDIT") and tag=="S":
                        if con.recv(1):raise RuntimeError("open observation socket at shipout")
                        self.detail.queues[phase,page]=queues
                else:
                    tag,phase,pid,parent,page,keeper=msg.decode().split()
                try: self.event(tag,phase,int(pid),int(parent),int(page),int(keeper))
                except (FileNotFoundError,ProcessLookupError):
                    self.unknown=True
                except Exception as exc:
                    self.errors.append(str(exc))
                if os.getenv("LEAF_R3_AUDIT") and tag=="S":
                    os.write(self.ack_write,b"1")
                    continue
                try: con.sendall(b"1")
                except BrokenPipeError: self.unknown=True

    def event(self,tag,phase,pid,parent,page,keeper):
        self.seen.add(pid)
        log=self.audit.take(pid)
        if phase not in ("O","N","T"): return
        if self.base is not None:
            if tag=="C":
                parent_records=self.audit.take(parent)
                self.account_forks(parent,parent_records)
                memory=[r for r in parent_records if r[1] not in ("clone","clone3")]
                if memory:
                    self.forks.setdefault(parent,set()).update(self.base.audited(memory)|Image(parent).audited(memory))
            self.account_forks(pid,log)
        log=[r for r in log if r[1] not in ("clone","clone3")]
        if tag=="C":
            if parent not in self.forks: self.unknown=True
            self.chains[pid]=set(self.forks.get(parent,()))
        if tag not in ("F","S","K","C"): raise ValueError(tag)
        if tag=="K":
            previous=self.ship_calls[phase]
            current=self.audit.totals.copy()
            changes=(current-previous)
            self.ship_calls[phase]=current
            notifications=sum(n for call,n in changes.items() if call not in ("clone","clone3"))
            if page < self.target:
                terminate(keeper)
                return
            self.seen.add(keeper)
            if log:
                self.chains[pid].update(self.base.audited(log) | Image(pid).audited(log))
            bits=array("Q",self.chains[pid])
            if phase=="O":
                self.snapshots[page]=(keeper,bits)
                self.old_calls[page]=notifications
                self.old_pss=sum(pss(p) for p,_ in self.snapshots.values())
                self.supervisor_peak=max(self.supervisor_peak,pss(os.getpid()))
                self.pss_peak=max(self.pss_peak,group_pss(pid))
                while self.snapshots and self.pss_peak>1464843 and group_pss(pid)>1464843:
                    index=min(self.snapshots)
                    terminate(self.snapshots.pop(index)[0]);self.evicted+=1
            elif page in self.snapshots:
                old,oldbits=self.snapshots.pop(page)
                extra=self.audit.take(keeper)+self.audit.take(old)
                self.jobs.append(self.pool.submit(self.pair,page,old,keeper,oldbits,bits,extra,notifications))
            else: terminate(keeper)
            return
        common_start=self.base is None
        if common_start:
            if tag!="F" or phase!="O": return
            self.cold_helpers=self.audit.baseline_helpers(self.seen)
            self.base=Image(pid)
            self.rootpid=pid
            if os.getenv("LEAF_R3_AUDIT"):
                self.audit_start=len(self.audit.identity_calls)
            self.before_pss=group_pss(pid)
        if phase=="N" and tag=="F" and pid!=self.rootpid: self.same_root=False
        if self.detail and tag=="S": self.detail.kernel(phase,page,pid)
        begin=time.monotonic_ns()
        image=Image(pid)
        if self.detail and self.detail.gate and tag=="S" and phase in ("O","N"):
            self.vvar_pages[phase,page]=sum(bool(word & (1<<63)) for mapping in image.maps
                    if mapping.name.startswith("[vvar") for word in mapping.words)
        if self.detail and self.detail.producer_copies and tag=="S" and phase in ("O","N") and page>=self.target:
            self.detail.producer_copies.capture(phase,page,pid,image)
        chain=self.chains.setdefault(pid,set())
        if self.detail and common_start:
            chain.update(self.detail.initial(image))
        else:
            chain.update(image.candidates)
        chain.update(image.audited(log))
        chain.update(self.base.audited(log))
        self.hold_ms+=(time.monotonic_ns()-begin)/1e6
        if tag in ("F","S"): self.expected_forks[pid]+=1
        if tag=="F":
            self.forks[pid]=set(chain)
            self.ship_calls.setdefault(phase,self.audit.totals.copy())

    def account_forks(self,pid,records):
        for _,call,_ in records:
            if call not in ("clone","clone3"): continue
            if self.expected_forks[pid]: self.expected_forks[pid]-=1
            else:
                self.unexpected_forks+=1
                self.unknown=True

    def pair(self,page,oldpid,newpid,oldbits,newbits,log,notifications):
        try:
            begin=time.monotonic_ns()
            if self.detail:
                self.detail.prepare(page,oldpid,newpid)
            old,new=Image(oldpid),Image(newpid)
            candidates=set(oldbits)|set(newbits)|old.candidates|new.candidates
            candidates.update(old.audited(log)|new.audited(log)|self.base.audited(log))
            base=self.base.pfns
            # Map membership differences themselves force rejection and examination.
            for image in (old,new):
                candidates.update(base.keys() ^ image.pfns.keys())
            oracle=any(base.values())
            tracker_misses=Counter()
            if self.detail and self.detail.gate:
                if oracle:
                    for image in (old,new):
                        for mapping in image.maps:
                            for address in range(mapping.lo,mapping.hi):
                                if address in candidates or address not in image.pfns or image.pfns[address]==base.get(address):
                                    continue
                                region=mapping.name or "anonymous"
                                tracker_misses[region,old.pfns.get(address)==new.pfns.get(address)]+=1
                # A change of physical backing may be invisible to the exclusive
                # bit. Both real process maps define the comparison, including
                # previously shared anonymous pages. This works without PFNs.
                for image in (old,new):
                    for mapping in image.maps:
                        candidates.update(range(mapping.lo,mapping.hi))
            misses=sum(1 for img in (old,new) for a,p in img.pfns.items()
                       if a not in candidates and base.get(a)!=p) if oracle else -1
            costs=compare(oldpid,newpid,old,new,candidates,self.detail.fd() if self.detail else -1)
            row=dict(page=page,old_pid=oldpid,new_pid=newpid,maps_equal=int(old.text==new.text),
                     same_root=int(self.same_root),candidate_pages=len(candidates),
                     compared_bytes=costs.bytes,unreadable_bytes=costs.unavailable,
                     compare_ms=round(costs.ns/1e6,3),oracle_misses=misses,
                     old_notifications=self.old_calls[page],new_notifications=notifications,
                     first_reject_ms=round(costs.first_reject_ns/1e6,3),
                     attempt_ms=round((time.monotonic_ns()-begin)/1e6,3))
            row.update(zip(REGIONS,costs.mismatch))
            if self.detail and self.detail.gate:
                row["segment_oracle_misses"]=sum(tracker_misses.values())
                row["old_vvar_resident_pages"]=self.vvar_pages["O",page]
                row["new_vvar_resident_pages"]=self.vvar_pages["N",page]
                row["segment_miss_regions"]="|".join(f"{region},{same}:{count}" for (region,same),count in sorted(tracker_misses.items()))
                same_ranges,changed,_=self.detail.producer_copies.results[page]
                row["producer_ranges_equal"]=int(same_ranges)
                row["producer_different_bytes"]=sum(value[1] for value in changed.values())
                row["producer_mismatch_regions"]="|".join(f"{value[0]}:{value[1]}" for value in changed.values())
            if self.detail:
                row.update(self.detail.inspect(page,oldpid,newpid,old,new,self.base,candidates))
                if self.detail.gate and not (self.detail.out/"mapping-classes.json").exists():
                    import shadow
                    (self.detail.out/"mapping-classes.json").write_text(json.dumps(shadow.inaccessible(old), indent=2))
                if self.detail.gate:
                    import shadow
                    old_reads,edit,offset,old_positions=self.old_proof
                    front=self.detail.front
                    positions={int(parts[1]):parts[2:] for line in Path("/tmp/r1-positions").read_text().splitlines()
                               if (parts:=line.split()) and len(parts)>=2}
                    required=("inputs","table","fences","trace")
                    available=all((front/f"{side}-{page}-{category}").exists()
                                  for category in required for side in ("O","N"))
                    row["online_front_available"]=int(available)
                    row["old_future_clock_reads"]=sum(k>=page and op in (1,2,3) for phase,k,op in self.external_inputs if phase==ord("O"))
                    row["old_future_numeric_tid_reads"]=sum(k>=page and op==4 for phase,k,op in self.external_inputs if phase==ord("O"))
                    row["online_inputs_equal"]=0
                    if available and page in positions and positions[page]==old_positions.get(page):
                        overlap,mutable=shadow.input_at_shipout(front,page,old_reads,edit["path"],offset,
                                                                 edit["before"].encode(),edit["after"].encode())
                        row["online_inputs_equal"]=int(not overlap and not mutable and all(
                            (front/f"O-{page}-{category}").read_bytes()==(front/f"N-{page}-{category}").read_bytes()
                            for category in required[1:]))
                    row["comparison_complete_ms"]=(time.monotonic_ns()-self.new_start)/1e6
                    row["matching_check_ms"]=(time.monotonic_ns()-begin)/1e6
            self.rows.append(row)
        finally:
            terminate(oldpid); terminate(newpid)

    def finish(self):
        for job in self.jobs: job.result()
        self.audit.take(-1)
        if os.getenv("LEAF_R3_AUDIT"):
            calls=self.audit.identity_calls[self.audit_start:]
            summary=Counter((name,fd if name.startswith("logfd.") else -1) for _,name,fd in calls)
            with (self.detail.out/"syscalls.csv").open("w") as stream:
                table=csv.writer(stream)
                table.writerow(("call","log_fd","count"))
                table.writerows((op,fd,count) for (op,fd),count in sorted(summary.items()))
        for pid,records in self.audit.pending.items():
            if pid in self.seen: self.account_forks(pid,records)
        unknown={pid:self.audit.origin.get(pid) for pid in set(self.audit.pending) - self.seen}
        self.unknown |= bool(unknown)
        self.audit.unsafe |= not self.audit.workers or Path("/tmp/r1-audit-off").exists()
        self.unknown_details=unknown
        if self.errors: raise RuntimeError(self.errors[0])
        for p,_ in self.snapshots.values(): terminate(p)
        self.snapshots.clear()

    def close(self):
        self.done.set(); self.thread.join(); self.socket.close()
        self.pool.shutdown(); self.audit.close()
        os.close(self.ack_read);os.close(self.ack_write)


def request(proc, msg, timing=None):
    start=time.monotonic_ns()
    proc.stdin.write(json.dumps(msg)+"\n");proc.stdin.flush()
    for line in proc.stdout:
        e=json.loads(line)
        if timing is not None and e["event"] in ("visible","frame"):
            timing.setdefault(e["event"],(time.monotonic_ns()-start)/1e6)
        if e["event"]=="frame":
            assert not e["diagnostics"],e["diagnostics"]
            return e
    raise RuntimeError("driver closed")


def pixels(frame):
    return subprocess.check_output(["/texpresso/live2/build/leaf-export","--digest",*[p["image"] for p in frame["pages"]]])

def read_extents():
    reads=[]
    for line in Path("/tmp/r1-input").read_text().splitlines():
        side,page,instance,pos,size,data,path=line.split("\t",6)
        reads.append((side,int(page),int(instance),int(pos),int(size),data,path))
    return reads


def fixture(name, scenario, out):
    with tempfile.TemporaryDirectory() as tmp:
        tmp=Path(tmp)
        Path("/tmp/r1-input").unlink(missing_ok=True)
        Path("/tmp/r1-input.bin").unlink(missing_ok=True)
        Path("/tmp/r1-positions").unlink(missing_ok=True)
        Path("/tmp/r3-external").unlink(missing_ok=True)
        adversarial=name in ("macro","equation","float","reopened","time-inputs")
        paper=(Path("spikes/live2/research/fixtures") if adversarial else Path("fixtures"))/name
        if name=="zh-long":
            paper=tmp/name;paper.mkdir();long_survey(paper)
        changes=Path("spikes/live2/research/fixtures/edits.jsonl") if adversarial else Path(f"fixtures/edits/{scenario}.jsonl")
        edit=next(e for e in map(json.loads,changes.read_text().splitlines()) if e["fixture"]==name)
        wanted=edit["page"]
        before=(paper/edit["path"]).read_text()
        off=before.encode().index(edit["before"].encode())
        def change(a,b):return {"op":"change","path":edit["path"],"from":off,"to":off+len(a.encode()),"text":b,"visible":wanted}
        forward=change(edit["before"],edit["after"]);reverse=change(edit["after"],edit["before"])
        args=["/build/release/leaf-live",paper,tmp]
        original=dict(op="open",path="main.tex",text=(paper/"main.tex").read_text(),visible=wanted)
        edited=dict(op="open",path=edit["path"],text=before.replace(edit["before"],edit["after"]),visible=wanted)
        env={**os.environ,"LEAF_TEXPRESSO":str(ROOT/"texpresso"),"GLIBC_TUNABLES":TUNABLES,"LEAF_R1_EDITED":edit["path"]}
        env["TMPDIR"]=str(tmp)
        if os.getenv("LEAF_R2_OUT"):
            env["GLIBC_TUNABLES"]+=":glibc.malloc.tcache_count=0:glibc.malloc.mxfast=0"
            env["LEAF_R2_FRONT"]=str(tmp/"front")
            if os.getenv("LEAF_R2_CONTROL","").startswith("eager-"):
                env["LD_BIND_NOW"]="1"
            if not os.getenv("LEAF_R2_CONTROL","").startswith("raw-"):
                env["LEAF_R2_PIN"]="1"
            (tmp/"front").mkdir()
        phase=Path("/tmp/r1-phase");phase.unlink(missing_ok=True)
        Path("/tmp/r1-audit-off").unlink(missing_ok=True)
        expected=[]
        for msg in (original,edited):
            fresh_session=CompareSession(tmp,wanted)
            try:
                with subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,
                        env={**env,"LEAF_R3_ACK_FD":str(fresh_session.ack_read)},pass_fds=(fresh_session.ack_read,)) as fresh:
                    expected.append(pixels(request(fresh,msg)))
                    fresh.stdin.write('{"op":"quit"}\n');fresh.stdin.flush()
            finally:
                fresh_session.close()
        if os.getenv("LEAF_R3_PFN"):
            sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"r3a"))
            from fast import FastSession
            session=FastSession(tmp,wanted)
            (tmp/"stat").mkdir()
            env.update(LEAF_TEXPRESSO=str(Path("spikes/live2/research/r3a/trace-metadata").resolve()),
                       LEAF_R3_METADATA=str(tmp/"stat"))
        else:
            session=CompareSession(tmp,wanted)
        try:
            with subprocess.Popen(args,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,
                    env={**env,"LEAF_R3_ACK_FD":str(session.ack_read)},pass_fds=(session.ack_read,)) as proc:
                request(proc,original)
                request(proc,forward)
                mode=os.getenv("LEAF_R2_CONTROL","real")
                control=mode.removeprefix("raw-").removeprefix("dead-").removeprefix("eager-")
                if control=="new": request(proc,reverse)
                capture=Path("/tmp/r2-capture")
                posfile=Path("/tmp/r1-positions")
                capture.touch()
                if mode.startswith("dead-"): Path("/tmp/r2-dead-test").write_bytes(b"A")
                phase.write_text("O")
                session.old_meta_start=time.time_ns()
                old=request(proc,forward if control=="new" else reverse)
                session.old_meta_end=time.time_ns()
                old_pixels=pixels(old)
                assert old_pixels==expected[int(control=="new")]
                oldpositions=posfile.read_text()
                external=Path("/tmp/r3-external")
                session.external_inputs=list(struct.iter_unpack("=iii",external.read_bytes())) if external.exists() else []
                posfile.unlink()
                if session.detail and session.detail.gate:
                    session.old_proof=(read_extents(),edit,off,
                        {int(parts[1]):parts[2:] for line in oldpositions.splitlines() if (parts:=line.split())})
                capture.unlink()
                if control in ("old","new"):
                    phase.write_text("T")
                    request(proc,forward if control=="old" else reverse)
                phase.write_text("N")
                capture.touch()
                if mode.startswith("dead-"): Path("/tmp/r2-dead-test").write_bytes(b"B")
                timing={} if os.getenv("LEAF_R3_AUDIT") else None
                session.new_start=time.monotonic_ns()
                session.new_meta_start=time.time_ns()
                new=request(proc,reverse if control=="old" else forward,timing)
                session.new_meta_end=time.time_ns()
                if timing is not None:
                    (out/"timing.json").write_text(json.dumps(timing))
                new_pixels=pixels(new)
                assert new_pixels==expected[int(control!="old")]
                capture.unlink()
                positions_new=posfile.read_text()
                posfile.write_text(oldpositions+"".join("N"+line[1:] for line in positions_new.splitlines(keepends=True)))
                session.finish()
                phase.unlink()
                proc.stdin.write('{"op":"quit"}\n');proc.stdin.flush()
        finally:
            session.close()
        if not session.rows: raise RuntimeError("no frozen pairs: "+str(session.errors))
        if os.getenv("LEAF_R3_PFN"):
            session.report(out,tmp,name,scenario,old_pixels,new_pixels,edit,off)
            return
        if session.detail and session.detail.gate:
            (out/"old-external-inputs.json").write_text(json.dumps(session.external_inputs))
        if session.detail and session.detail.gate:
            (out/"verified-pixels.json").write_text(json.dumps({
                "engine":str(ROOT/"r1-xetex"), "dpi":72,
                "old":old_pixels.decode().splitlines(), "new":new_pixels.decode().splitlines()}))
        reads=read_extents()
        blob=Path("/tmp/r1-input.bin").read_bytes()
        oldlen=len(edit["before"].encode())
        delta=len(edit["after"].encode())-oldlen
        positions={}
        for line in Path("/tmp/r1-positions").read_text().splitlines():
            side,k,*streams=line.split()
            state=[]
            for stream in streams:
                slot,edited,pos=map(int,stream.split(","))
                if side=="N" and edited and pos>=off+oldlen+delta:
                    pos-=delta
                state.append((slot,edited,pos))
            positions[side,int(k)]=state
        def future_sequence(phase,page):
            records=[]
            slots={}
            for side,k,instance,pos,size,payload,path in reads:
                if side!=phase or k<page or size==0: continue
                key=path,instance
                if key not in slots: slots[key]=len(slots)
                start=int(payload)
                if side=="N" and path.endswith(edit["path"]) and pos>=off+oldlen+delta:
                    pos-=delta
                records.append((path,slots[key],pos,min(size,0),blob[start:start+max(size,0)]))
            return records
        for row in session.rows:
            page=row["page"]
            if session.detail:
                for category in ("table","fences","trace"):
                    left=tmp/"front"/f"O-{page}-{category}"
                    right=tmp/"front"/f"N-{page}-{category}"
                    row[f"frontend_{category}_equal"]=int(left.is_file() and right.is_file() and left.read_bytes()==right.read_bytes())
            row["observed_positions_equal"]=int(positions["O",page]==positions["N",page])
            row["old_edited_open"]=int(any(edited for _,edited,_ in positions["O",page]))
            row["new_edited_open"]=int(any(edited for _,edited,_ in positions["N",page]))
            row["observed_future_input_equal"]=int(future_sequence("O",page)==future_sequence("N",page))
            future=[r for r in reads if r[0]=="O" and r[1]>=page and r[4]>0]
            row["future_reads"]=len(future)
            row["future_edited_file_reads"]=sum(r[6].endswith(edit["path"]) for r in future)
            row["future_generated_reads"]=sum(r[6].endswith((".aux",".toc",".out",".bbl")) for r in future)
            if session.detail and session.detail.gate:
                import shadow
                shadow.evaluate(row,tmp/"front",reads,edit,off,old_pixels.splitlines(),new_pixels.splitlines())
        dest=out/f"{name}-{scenario}.csv"
        with dest.open("w") as file:
            wr=csv.DictWriter(file,session.rows[0].keys());wr.writeheader();wr.writerows(sorted(session.rows,key=lambda r:r["page"]))
        if os.environ.get("LEAF_R1_REQUIRE_ORACLE") and any(r["oracle_misses"]!=0 for r in session.rows):
            raise RuntimeError(f"PFN verification failed; see {dest}")
        print(name,scenario,"pairs",len(session.rows),"compare_cpu",session.compare_cpu,"same_root",session.same_root,
              "start_pss",session.before_pss,"old_keeper_pss",session.old_pss,"peak_old_group_pss",session.pss_peak,
              "supervisor_peak_kib",session.supervisor_peak,"setup_helpers",session.cold_helpers,"unexpected_forks",session.unexpected_forks,"boundary_scan_total_ms",round(session.hold_ms,2),"evicted",session.evicted,"unattributed",session.unknown,"unknown_origins",session.unknown_details,"unsafe_audit",session.audit.unsafe,
              "syscalls",dict(session.audit.totals),"verified",len(old["pages"])+len(new["pages"]),flush=True)
        while True:
            try:
                if not os.waitpid(-1,os.WNOHANG)[0]: break
            except ChildProcessError: break


if __name__=="__main__":
    # Keep orphaned diagnostic children in this benchmark process tree.
    if ctypes.CDLL(None).prctl(36,1,0,0,0): raise RuntimeError("subreaper")
    fixture(sys.argv[1],sys.argv[2],Path(sys.argv[3]))
