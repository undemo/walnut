"""Distinguish a write history from the current sharing of a physical page."""
import ctypes
import mmap
import os
import struct

page = os.sysconf("SC_PAGE_SIZE")
private = mmap.mmap(-1, 4 * page, flags=mmap.MAP_PRIVATE | mmap.MAP_ANONYMOUS)
shared = mmap.mmap(-1, page, flags=mmap.MAP_SHARED | mmap.MAP_ANONYMOUS)
private[::page] = b"abcd"
shared[0] = 1
addresses = [ctypes.addressof(ctypes.c_char.from_buffer(private)) + i * page for i in range(4)]
addresses.append(ctypes.addressof(ctypes.c_char.from_buffer(shared)))
command, reply = os.pipe(), os.pipe()
pid = os.fork()
if not pid:
    os.close(command[1])
    os.close(reply[0])
    with open("/proc/self/clear_refs", "w") as file:
        file.write("4")
    private[0] = private[2 * page] = 9
    os.write(reply[1], b"a")
    os.read(command[0], 1)
    assert shared[0] == 7 and private[page] == ord("b")
    os.write(reply[1], b"b")
    os.read(command[0], 1)
    child = os.fork()
    if not child:
        os.read(command[0], 1)
        os._exit(0)
    os.write(reply[1], b"c")
    os.waitpid(child, 0)
    os._exit(0)

os.close(command[0])
os.close(reply[1])
with open(f"/proc/{pid}/pagemap", "rb", buffering=0) as pagemap:
    def bits(label):
        words = [struct.unpack("=Q", os.pread(pagemap.fileno(), 8, a // page * 8))[0]
                 for a in addresses]
        result = tuple("".join(str((w >> n) & 1) for w in words) for n in (55, 56))
        print(label, "soft_dirty", result[0], "exclusive", result[1], flush=True)
        return result

    assert os.read(reply[0], 1) == b"a"
    dirty, exclusive = bits("child_wrote_private_0_2")
    soft_supported = dirty[:4] == "1010"
    print("soft_dirty_detects_known_writes", soft_supported, flush=True)
    assert exclusive[:4] == "1010"
    private[page], shared[0] = 99, 7
    os.write(command[1], b"b")
    assert os.read(reply[0], 1) == b"b"
    dirty, exclusive = bits("parent_wrote_private_1_and_shared")
    assert (not soft_supported or dirty == "10100") and exclusive[1] == "1"
    os.write(command[1], b"c")
    assert os.read(reply[0], 1) == b"c"
    dirty, exclusive = bits("child_forked_again")
    assert (not soft_supported or dirty == "10100") and exclusive[0] == exclusive[2] == "0"
    os.write(command[1], b"d")
    assert os.waitpid(pid, 0)[1] == 0
