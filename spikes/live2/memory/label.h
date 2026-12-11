/* Mark only whole pages owned by the allocation. These mapping hints appear in
   smaps even on kernels built without CONFIG_ANON_VMA_NAME. */
#include <stdint.h>
#include <string.h>
#include <sys/mman.h>
#include <unistd.h>

static void leaf_label(const void *base, size_t length, const char *name)
{
    const uintptr_t page = (uintptr_t)sysconf(_SC_PAGESIZE);
    const uintptr_t lo = ((uintptr_t)base + page - 1) & ~(page - 1);
    const uintptr_t hi = ((uintptr_t)base + length) & ~(page - 1);
    if (!base || hi <= lo) return;
    int pattern = MADV_NORMAL;
    if (name && !strcmp(name, "leaf-font")) pattern = MADV_SEQUENTIAL;
    if (name && (!strcmp(name, "leaf-pixels") || !strcmp(name, "leaf-tex-array")))
        pattern = MADV_RANDOM;
    madvise((void *)lo, hi - lo, pattern);
    madvise((void *)lo, hi - lo, name ? MADV_DONTDUMP : MADV_DODUMP);
}
