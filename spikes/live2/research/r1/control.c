/* Compare PFN equality for one anonymous page in this experiment's children.
 * PFN values are never reported. The ancestor keeps the original page live. */
#define _GNU_SOURCE
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <fcntl.h>
#include <sys/mman.h>
#include <sys/wait.h>
#include <unistd.h>

static uint64_t entry(pid_t pid, void *address, size_t size)
{
    char path[64];
    snprintf(path, sizeof(path), "/proc/%d/pagemap", pid);
    int fd = open(path, O_RDONLY);
    uint64_t value;
    if (fd < 0 || pread(fd, &value, sizeof(value), (uintptr_t)address/size*8) != sizeof(value))
        abort();
    close(fd);
    return value;
}

static int candidate(uint64_t word)
{
    return (word >> 56 & 1) || !(word >> 63) || (word >> 62 & 1);
}

static void transfer(int fd, int sending)
{
    char c = 'a';
    if ((sending ? write(fd,&c,1) : read(fd,&c,1)) != 1) abort();
}

int main(void)
{
    size_t size = sysconf(_SC_PAGESIZE);
    unsigned char *region = mmap(NULL, 3*size, PROT_NONE, MAP_PRIVATE|MAP_ANONYMOUS, -1, 0);
    if (region == MAP_FAILED || mprotect(region+size,size,PROT_READ|PROT_WRITE)) return 1;
    unsigned char *page = region + size;
    *page = 73;
    int ready[2], release[2];
    if (pipe(ready) || pipe(release)) return 1;
    pid_t snapshot = fork();
    if (snapshot < 0) return 1;
    if (!snapshot) {
        /* This process is S. Its parent also retains the original mapping. */
        uint64_t s = entry(getpid(), page, size);
        int old_set = candidate(s);
        pid_t old = fork();
        if (old < 0) _exit(1);
        if (!old) {
            transfer(ready[1],1);
            transfer(release[0],0);
            _exit(*page != 73);
        }
        transfer(ready[0],0);
        int new_set = old_set || candidate(entry(getpid(),page,size));
        pid_t fresh = fork();
        if (fresh < 0) _exit(1);
        if (!fresh) {
            if (madvise(page,size,MADV_DONTNEED) || *(volatile unsigned char *)page != 0) _exit(2);
            transfer(ready[1],1);
            transfer(release[0],0);
            _exit(0);
        }
        transfer(ready[0],0);
        uint64_t o = entry(old,page,size), n = entry(fresh,page,size);
        old_set |= candidate(o);
        new_set |= candidate(n);
        const uint64_t pfn_mask = (UINT64_C(1)<<55)-1;
        int exposed = (s & pfn_mask) != 0;
        int changed = (s & pfn_mask) != (n & pfn_mask);
        printf("pfn_available=%d old_candidate=%d new_candidate=%d "
               "old_matches_snapshot_pfn=%d new_differs_snapshot_pfn=%d "
               "bytes_old=73 bytes_new=0 oracle_misses=%d\n",
               exposed,old_set,new_set,(s&pfn_mask)==(o&pfn_mask),changed,
               exposed && changed && !(old_set||new_set));
        fflush(stdout);
        transfer(release[1],1);
        transfer(release[1],1);
        int a,b;
        waitpid(old,&a,0); waitpid(fresh,&b,0);
        _exit((a || b || !exposed) ? 1 : 0);
    }
    int status;
    waitpid(snapshot,&status,0);
    return !WIFEXITED(status) || WEXITSTATUS(status);
}
