/* Scan a paused child, so the measurement itself does not dirty its heap. */
#define _GNU_SOURCE
#include <fcntl.h>
#include <inttypes.h>
#include <linux/userfaultfd.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/syscall.h>
#include <time.h>
#include <unistd.h>

struct span { uint64_t start, end; };
enum area { TEX_ARRAY, BRK_HEAP, ANON, OTHER, AREAS };

static int64_t now(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return t.tv_sec * 1000000000LL + t.tv_nsec;
}

static int userfault(void)
{
    int fd = syscall(SYS_userfaultfd, O_NONBLOCK | O_CLOEXEC | UFFD_USER_MODE_ONLY);
    if (fd < 0) { perror("userfaultfd(USER_MODE_ONLY)"); return 0; }
    struct uffdio_api api = {.api = UFFD_API};
    if (ioctl(fd, UFFDIO_API, &api) < 0) { perror("UFFDIO_API"); return 1; }
    printf("userfaultfd_writeprotect=%d\n", !!(api.features & UFFD_FEATURE_PAGEFAULT_FLAG_WP));
    close(fd);
    return 0;
}

int main(int argc, char **argv)
{
    if (argc == 2 && !strcmp(argv[1], "--uffd")) return userfault();
    if (argc != 4) return 2;
    const long page_size = sysconf(_SC_PAGESIZE);
    struct span tex[32];
    int ntex = 0;
    char path[80];
    snprintf(path,sizeof(path),"/tmp/r0-ranges-%s",argv[1]);
    FILE *regions = fopen(path, "r");
    if (!regions) return 1;
    while (ntex < 32 && fscanf(regions, "%" SCNx64 " %" SCNx64,
           &tex[ntex].start, &tex[ntex].end) == 2) ntex++;
    fclose(regions);
    snprintf(path, sizeof(path), "/proc/%s/pagemap", argv[1]);
    int pm = open(path, O_RDONLY);
    if (pm < 0) { perror("pagemap"); return 1; }
    snprintf(path, sizeof(path), "/proc/%s/maps", argv[1]);
    int64_t start = now();
    FILE *maps = fopen(path, "r");
    if (!maps) return 1;
    uint64_t entries[8192], total = 0, present = 0, dirty_absent = 0;
    unsigned dirty[AREAS] = {0}, exclusive[AREAS] = {0};
    char line[4096];
    while (fgets(line, sizeof(line), maps)) {
        uint64_t lo, hi;
        char perms[8];
        int consumed = 0;
        if (sscanf(line, "%" SCNx64 "-%" SCNx64 " %7s %*s %*s %*s %n",
            &lo, &hi, perms, &consumed) != 3) return 1;
        if (perms[0] != 'r') continue;
        char *name = line + consumed;
        enum area base = !strncmp(name, "[heap]", 6) ? BRK_HEAP :
                         (*name == '\n' || *name == 0) ? ANON : OTHER;
        for (uint64_t addr = lo; addr < hi;) {
            size_t n = (hi - addr) / page_size;
            if (n > 8192) n = 8192;
            if (pread(pm, entries, n*8, addr/page_size*8) != (ssize_t)(n*8)) return 1;
            total += n;
            for (size_t i = 0; i < n; ++i, addr += page_size) {
                uint64_t word = entries[i];
                if (!(word >> 63)) { dirty_absent += (word >> 55) & 1; continue; }
                present++;
                if (!(word & (3ULL << 55))) continue;
                enum area loc = base;
                for (int j = 0; j < ntex; j++)
                    if (tex[j].start < addr + page_size && addr < tex[j].end) { loc = TEX_ARRAY; break; }
                dirty[loc] += (word >> 55) & 1;
                exclusive[loc] += (word >> 56) & 1;
            }
        }
    }
    fclose(maps);
    close(pm);
    int64_t scanned = now();
    if (!strcmp(argv[3], "reset")) {
        snprintf(path, sizeof(path), "/proc/%s/clear_refs", argv[1]);
        int fd = open(path, O_WRONLY);
        if (fd < 0 || write(fd, "4", 1) != 1) { perror("clear_refs"); return 1; }
        close(fd);
    }
    printf("%s,%s,%" PRIu64 ",%" PRIu64 ",%" PRIu64 ",%.3f,%.3f",
           argv[1],argv[2],total,present,dirty_absent,(scanned-start)/1e6,(now()-scanned)/1e6);
    for (int i=0;i<AREAS;i++) printf(",%u",dirty[i]);
    for (int i=0;i<AREAS;i++) printf(",%u",exclusive[i]);
    putchar('\n');
    return 0;
}
