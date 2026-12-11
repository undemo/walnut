"""Inventory identity readers in the exact Debian source and symbols in the linked engine."""
import csv
import hashlib
from pathlib import Path
import re
import subprocess
import sys

source, binary, output = map(Path, sys.argv[1:])
version = subprocess.check_output(["dpkg-query", "-W", "-f=${Version}", "libc6"], text=True)
if version != "2.36-9+deb12u15":
    raise ValueError(f"unreviewed libc {version}")

families = {
    "lock owner": "pthread_mutex_lock pthread_mutex_trylock pthread_mutex_timedlock pthread_mutex_unlock "
                  "pthread_mutex_consistent pthread_mutex_setprioceiling pthread_rwlock_common "
                  "pthread_rwlock_unlock pthread_rwlock_trywrlock",
    "thread scheduling": "tpp pthread_setschedprio pthread_setschedparam pthread_getschedparam "
                        "pthread_getaffinity pthread_setaffinity",
    "thread lifetime": "pthread_create pthread_join_common pthread_tryjoin pthread_cancel "
                       "nptl-stack pthreadP nptl_setxid",
    "signal target": "pthread_kill pthread_sigqueue",
    "other thread name": "pthread_getname pthread_setname",
    "encoded numeric id": "pthread_getcpuclockid",
    "fork or TLS initialization": "_Fork dl-tls_init_tp fork",
    "timer helper": "timer_routines",
}
by_file = {name: family for family, words in families.items() for name in words.split()}
# Also match generated libthread_db field accessors and multiline THREAD_GETMEM.
access = re.compile(r"(?:->\s*tid\b|THREAD_(?:GET|SET)MEM\s*\([^,]*,\s*tid\b|"
                    r"\bpthread\s*,\s*tid\b|\b_thread_db_pthread_tid\b|"
                    r"\bINVALID_(?:NOT_TERMINATED_)?TD_P\s*\()")
roots = ("nptl", "nptl_db", "sysdeps/pthread", "sysdeps/nptl", "sysdeps/aarch64",
         "sysdeps/unix/sysv/linux", "sysdeps/unix/sysv/linux/aarch64")
arch = {"aarch64", "alpha", "arc", "arm", "csky", "hppa", "i386", "ia64", "loongarch",
        "m68k", "microblaze", "mips", "nios2", "or1k", "powerpc", "riscv", "s390",
        "sh", "sparc", "x86", "x86_64"}
files = set()
for root in roots:
    for path in (source/root).rglob("*"):
        if path.suffix not in (".h", ".c", ".S", ".sym", ".def"):
            continue
        rel = path.relative_to(source).parts
        if set(rel) & (arch - {"aarch64"}) or path.name.startswith(("tst-", "test-")):
            continue
        files.add(path)
report = []
for path in sorted(files):
    data = path.read_text(errors="replace")
    # Preserve offsets and line numbers while excluding commented-out expressions.
    code = re.sub(r"/\*.*?\*/|//[^\n]*", lambda m: re.sub(r"[^\n]", " ", m[0]), data, flags=re.S)
    for match in access.finditer(code):
        line = code.count("\n", 0, match.start()) + 1
        name = path.relative_to(source)
        family = by_file.get(path.stem, "review")
        if match[0].startswith("INVALID_"):
            family = "positive identity validation"
        if name.parts[0] == "nptl_db" or path.name in ("structs.def", "thread_db.h"):
            family = "debugger interface"
        report.append((str(name), line, family))
with (output/"live2-r3-readers.csv").open("w") as stream:
    w = csv.writer(stream)
    w.writerow(("source", "line", "family"))
    w.writerows(report)

ldd = subprocess.check_output(["ldd", binary], text=True)
libraries = {binary} | {Path(p) for p in re.findall(r"(?:=>\s+|^\s*)(/\S+)\s+\(", ldd, re.M)}
with (output/"live2-r3-imports.csv").open("w") as stream:
    w = csv.writer(stream)
    w.writerow(("elf", "symbol"))
    for lib in sorted(libraries):
        symbols = subprocess.check_output(["nm", "-D", "--undefined-only", lib], text=True)
        for entry in symbols.splitlines():
            name = entry.split()[-1].split("@")[0]
            if name.startswith(("pthread_", "__pthread_", "dlopen", "dlsym", "dlvsym", "gettid")):
                w.writerow((lib.name, name))
print(version, len(report), "source occurrences;", len(libraries), "ELF files")
for row in report:
    if row[-1] == "review":
        print(*row)
for p in sorted(source.parent.glob("*.dsc")):
    print(p.name, hashlib.sha256(p.read_bytes()).hexdigest())
