"""Observe our XeTeX child at rollback and shipout from its benchmark parent."""
from array import array
import csv
import hashlib
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import threading

PAGE = os.sysconf("SC_PAGE_SIZE")
AREAS = ("tex", "brk", "anonymous", "other")
SCAN = "/texpresso/r0/build/leaf-r0-scan"


def page_contents(pid):
    """Independent counts from present writable bytes. A restored write is invisible."""
    ranges = [tuple(int(s, 16) for s in line.split())
              for line in Path(f"/tmp/r0-ranges-{pid}").read_text().splitlines()]
    state, flags = {}, {}
    with open(f"/proc/{pid}/pagemap","rb",buffering=0) as pm, open(f"/proc/{pid}/mem","rb",buffering=0) as mem:
        for line in Path(f"/proc/{pid}/maps").read_text().splitlines():
            mapping, perm, offset, device, inode, *names = line.split(maxsplit=5)
            if not perm.startswith("rw"):
                continue
            name = names[0] if names else ""
            area = "brk" if name == "[heap]" else "anonymous" if not name else "other"
            lo, hi = (int(n,16) for n in mapping.split("-"))
            identity = (lo, perm, offset, device, inode, name)
            words = array("Q")
            words.frombytes(os.pread(pm.fileno(), 8 * ((hi-lo)//PAGE), 8*(lo//PAGE)))
            start = 0
            while start < len(words):
                if not words[start] >> 63:
                    start += 1
                    continue
                end = start + 1
                while end < len(words) and words[end] >> 63 and end - start < 256:
                    end += 1
                data = memoryview(os.pread(mem.fileno(), (end-start)*PAGE, lo+start*PAGE))
                for i in range(start,end):
                    address = lo+i*PAGE
                    category = "tex" if any(a < address+PAGE and address < b for a,b in ranges) else area
                    idx=(i-start)*PAGE
                    digest=hashlib.blake2b(data[idx:idx+PAGE],digest_size=16).digest()
                    state[address]=(category,identity,digest)
                    flags[address]=words[i]
                start=end
    return state, flags


def differing(current, old):
    return [address for address in current.keys() & old.keys()
            if current[address][1] == old[address][1]
            and current[address][2] != old[address][2]]


def count_changes(current, addresses):
    counts = dict.fromkeys(AREAS, 0)
    for address in addresses:
        counts[current[address][0]] += 1
    return [counts[k] for k in AREAS]


def observe(server, done, out, mode, failures):
    references, prior = {}, {}
    with (out / f"{mode}.csv").open("w") as file:
        writer = csv.writer(file)
        cols = ["pid","shipout","mapped","present","soft_dirty_absent","scan_ms","clear_ms"]
        writer.writerow(cols+[f"{m}_{a}" for m in ("dirty","exclusive","different_since_start","different_since_previous") for a in AREAS]+["changed_present_not_exclusive","changed_present_not_soft_dirty"])
        while not done.is_set():
            try:
                connection, _ = server.accept()
            except TimeoutError:
                continue
            with connection:
                pid, shipout = map(int, connection.recv(256).decode().split())
                try:
                    reset = "reset" if shipout < 0 or mode=="interval" else "keep"
                    result = subprocess.run([SCAN,str(pid),str(shipout),reset],capture_output=True,text=True)
                    if result.returncode and not Path(f"/proc/{pid}").exists() and shipout < 0:
                        continue
                    result.check_returncode()
                    state, flags = page_contents(pid)
                    reference = references.setdefault(pid, state)
                    previous = prior.get(pid, state)
                    changed = differing(state, previous)
                    missed = [sum(not ((flags[a] >> bit) & 1) for a in changed) for bit in (56,55)]
                    writer.writerow(result.stdout.strip().split(",")+count_changes(state, differing(state, reference))+count_changes(state, changed)+missed)
                    file.flush()
                    prior[pid] = state
                    connection.sendall(b"1")
                except (BrokenPipeError, ProcessLookupError):
                    pass
                except Exception as err:
                    failures.append(err)
                    try:
                        connection.sendall(b"1")
                    except BrokenPipeError:
                        pass


def request(proc, message):
    proc.stdin.write(json.dumps(message)+"\n")
    proc.stdin.flush()
    for line in proc.stdout:
        event=json.loads(line)
        if event["event"]=="frame":
            assert not event["diagnostics"], event["diagnostics"]
            return event
    raise RuntimeError("driver exited before final frame")


def digest(frame):
    return subprocess.check_output(["/texpresso/live2/build/leaf-export","--digest",
                                    *[p["image"] for p in frame["pages"]]])


def main(out):
    paper=Path("fixtures/zh-thesis")
    edit=next(r for r in map(json.loads,Path("fixtures/edits/page10.jsonl").read_text().splitlines()) if r["fixture"]==paper.name)
    before=(paper/edit["path"]).read_text()
    offset=before.encode().index(edit["before"].encode())
    driver=["/build/release/leaf-live",paper,"/tmp"]
    src=dict(op="open",path="main.tex",text=(paper/"main.tex").read_text(),visible=10)
    change={"op":"change","path":edit["path"],"from":offset,"to":offset+len(edit["before"].encode()),"text":edit["after"],"visible":10}
    # Fresh reference before profiling, in a separate uninstrumented process.
    with subprocess.Popen(driver,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as fresh:
        compiled=request(fresh,dict(op="open",path=edit["path"],text=before.replace(edit["before"],edit["after"]),visible=10))
        expected=digest(compiled)
        fresh.stdin.write('{"op":"quit"}\n'); fresh.stdin.flush()
    with subprocess.Popen(driver,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True) as fresh:
        original = digest(request(fresh,src))
        fresh.stdin.write('{"op":"quit"}\n'); fresh.stdin.flush()
    server = socket.socket(socket.AF_UNIX,socket.SOCK_STREAM)
    server.bind("/tmp/r0-observer")
    server.listen()
    server.settimeout(0.1)
    for mode in ("interval","cumulative"):
        marker=Path("/tmp/r0-edit")
        marker.unlink(missing_ok=True)
        env={**os.environ,"LEAF_PROFILE_EDIT":str(marker),"LEAF_TEXPRESSO":"/texpresso/r0/build/texpresso"}
        done=threading.Event()
        failures=[]
        observer=threading.Thread(target=observe,args=(server,done,out,mode,failures))
        observer.start()
        try:
            with subprocess.Popen(driver,stdin=subprocess.PIPE,stdout=subprocess.PIPE,text=True,env=env) as proc:
                request(proc,src)
                request(proc,change)
                reverse = {**change, "to":offset+len(edit["after"].encode()),"text":edit["before"]}
                request(proc,reverse)
                marker.touch()
                frame=request(proc,change)
                marker.unlink()
                assert frame["changed"]==[10] and digest(frame)==expected
                restored = request(proc,reverse)
                assert restored["changed"]==[10] and digest(restored)==original
                proc.stdin.write('{"op":"quit"}\n'); proc.stdin.flush()
        finally:
            done.set()
            observer.join()
        if failures:
            raise failures[0]
        with (out / f"{mode}.csv").open() as file:
            pages = [r for r in csv.DictReader(file) if int(r["shipout"]) > 0]
        assert [int(r["shipout"]) for r in pages] == list(range(10, 21))
        assert len({r["pid"] for r in pages}) == 1
        print(mode,"edited and restored fresh pixel checks passed",len(frame["pages"]),flush=True)


if __name__=="__main__":
    main(Path(sys.argv[1]))
