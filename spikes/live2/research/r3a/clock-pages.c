/* Test whether mere presence of a kernel clock page can distinguish later reads. */
#define _GNU_SOURCE
#include <fcntl.h>
#include <inttypes.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>
#include <time.h>
#include <unistd.h>

static unsigned present(int fd, uintptr_t lo, uintptr_t hi, long page)
{
    unsigned count = 0;
    for (uintptr_t at = lo; at < hi; at += (uintptr_t)page) {
        uint64_t word;
        if (pread(fd, &word, sizeof word, (off_t)(at / page * sizeof word)) != sizeof word)
            return (unsigned)-1;
        count += word >> 63;
    }
    return count;
}

int main(void)
{
    FILE *maps = fopen("/proc/self/maps", "r");
    char line[1024];
    uintptr_t lo = 0, hi = 0;
    if (!maps) return 1;
    while (fgets(line, sizeof line, maps))
        if (strstr(line, "[vvar]") && sscanf(line, "%"SCNxPTR"-%"SCNxPTR, &lo, &hi) == 2) break;
    fclose(maps);
    int fd = open("/proc/self/pagemap", O_RDONLY);
    long page = sysconf(_SC_PAGESIZE);
    if (!lo || fd < 0 || page <= 0) return 1;
    struct timeval a, b;
    unsigned first = present(fd, lo, hi, page);
    if (gettimeofday(&a, NULL)) return 1;
    unsigned second = present(fd, lo, hi, page);
    do { if (gettimeofday(&b, NULL)) return 1; } while (a.tv_sec == b.tv_sec && a.tv_usec == b.tv_usec);
    unsigned third = present(fd, lo, hi, page);
    printf("mapped_pages=%zu before=%u after_first=%u after_second=%u different_times=1\n",
           (size_t)((hi-lo)/page), first, second, third);
    struct timespec x, y;
    if (timespec_get(&x, TIME_UTC) != TIME_UTC) return 1;
    do { if (timespec_get(&y, TIME_UTC) != TIME_UTC) return 1; }
    while (x.tv_sec == y.tv_sec && x.tv_nsec == y.tv_nsec);
    printf("after_timespec_get=%u different_times=1\n", present(fd,lo,hi,page));
    close(fd);
}
