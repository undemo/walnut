#define _GNU_SOURCE
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <sys/uio.h>
#include <time.h>
#include <unistd.h>

struct region { uintptr_t lo, hi; unsigned category; };
struct costs { uint64_t bytes, unavailable, mismatch[5], ns, first_reject_ns; };
static uint64_t nano(void) {
    struct timespec t; clock_gettime(CLOCK_MONOTONIC,&t);
    return t.tv_sec*1000000000ULL+t.tv_nsec;
}
/* Called by the benchmark parent, only on its own two frozen children. */
int leaf_compare(int oldpid, int newpid, const struct region *ranges, size_t count, struct costs *out, int detail_fd)
{
    const size_t block=1<<20, page=sysconf(_SC_PAGESIZE);
    unsigned char *a=malloc(block), *b=malloc(block);
    if (!a || !b) { free(a); free(b); return -1; }
    uint64_t start=nano();
    for(size_t i=0;i<count;i++) for(uintptr_t addr=ranges[i].lo;addr<ranges[i].hi;) {
        size_t n=ranges[i].hi-addr;
        if(n>block)n=block;
        struct iovec remote={(void *)addr,n}, da={a,n}, db={b,n};
        ssize_t na=process_vm_readv(oldpid,&da,1,&remote,1,0);
        ssize_t nb=process_vm_readv(newpid,&db,1,&remote,1,0);
        size_t got=(na<0 || nb<0) ? 0 : (size_t)(na<nb?na:nb);
        out->bytes+=got;
        out->unavailable+=n-got;
        int differ = memcmp(a,b,got);
        if (!out->first_reject_ns && (differ || got != n)) out->first_reject_ns=nano()-start;
        if(differ) {
            for(size_t j=0;j<got;j+=page) {
                size_t len=got-j<page?got-j:page;
                if(memcmp(a+j,b+j,len)) {
                    out->mismatch[ranges[i].category]++;
                    if (detail_fd>=0) {
                        struct {uint64_t address; unsigned char bits[512];} record={.address=addr+j};
                        if (page!=4096) abort();
                        for (size_t k=0;k<len;k++) if (a[j+k]!=b[j+k])
                            record.bits[k/8] |= 1U<<(k%8);
                        if (write(detail_fd,&record,sizeof(record))!=(ssize_t)sizeof(record)) abort();
                    }
                }
            }
        }
        addr+=n;
    }
    out->ns=nano()-start; free(a); free(b);
    return 0;
}
