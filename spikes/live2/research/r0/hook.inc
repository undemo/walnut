#include <stdio.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

static pid_t probe_owner;

/* The observer reads pagemap while the typesetter waits at a shipout. */
void leaf_probe(int page)
{
    if (page < 0 && probe_owner == getpid()) return;
    const char *marker = getenv("LEAF_PROFILE_EDIT");
    if (!marker || access(marker, F_OK)) return;
    if (probe_owner != getpid()) {
        char name[64];
        snprintf(name, sizeof(name), "/tmp/r0-ranges-%d", getpid());
        FILE *file = fopen(name, "w");
        if (!file) abort();
#define REGION(ptr, count) fprintf(file, "%llx %llx\n", \
    (unsigned long long)(uintptr_t)(ptr), \
    (unsigned long long)(uintptr_t)((ptr) + (count)))
        REGION(mem, lo_mem_max + 1);
        REGION(&mem[hi_mem_min], mem_end - hi_mem_min + 1);
        REGION(eqtb, eqtb_top + 1);
        REGION(&hash[HASH_BASE], UNDEFINED_CONTROL_SEQUENCE - HASH_BASE);
        if (hash_high) REGION(&hash[EQTB_SIZE+1], hash_high);
        REGION(_xeq_level_array, EQTB_SIZE - INT_BASE + 1);
        REGION(save_stack, save_ptr);
        REGION(nest, nest_ptr);
        REGION(input_stack, input_ptr);
        REGION(buffer, first);
        REGION(param_stack, param_ptr);
        REGION(str_pool, pool_ptr);
        REGION(str_start, str_ptr - TOO_BIG_CHAR + 1);
        REGION(font_info, fmem_ptr);
        REGION(dvi_buf, dvi_ptr);
#undef REGION
        fclose(file);
        probe_owner = getpid();
    }
    int fd = socket(AF_UNIX, SOCK_STREAM, 0);
    struct sockaddr_un addr = {.sun_family = AF_UNIX, .sun_path = "/tmp/r0-observer"};
    if (fd < 0 || connect(fd, (struct sockaddr *)&addr, sizeof(addr))) abort();
    char ack;
    if (dprintf(fd, "%d %d\n", getpid(), page) < 0 || read(fd, &ack, 1) != 1) abort();
    close(fd);
}
