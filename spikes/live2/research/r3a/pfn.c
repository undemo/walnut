/* Called only for a pair of stopped XeTeX children retained by the fixture. */
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/uio.h>
#include <unistd.h>

enum { page_size=4096, batch=64 };
struct mapping { uintptr_t lo,hi; unsigned anonymous,private_map,readable; };
struct mask { uintptr_t lo,hi; };
struct counts { uint64_t shared,zero,candidates,bytes,unavailable,different,unread_file_guard,unread_kernel; };
#define PRESENT (UINT64_C(1)<<63)
#define SWAPPED (UINT64_C(1)<<62)
#define PFN ((UINT64_C(1)<<55)-1)

static void mask_bytes(unsigned char *buf,uintptr_t start,size_t bytes,const struct mask *m)
{
    for(int i=0;i<3;i++){
        uintptr_t lo=m[i].lo>start?m[i].lo:start;
        uintptr_t hi=m[i].hi<start+bytes?m[i].hi:start+bytes;
        if(lo<hi) memset(buf+lo-start,0,hi-lo);
    }
}
static int read_range(pid_t pid,uintptr_t addr,size_t n,unsigned char *buf)
{
    struct iovec here={buf,n},there={(void*)addr,n};
    return process_vm_readv(pid,&here,1,&there,1,0)==(ssize_t)n;
}
static int pagemap(pid_t pid)
{
    char path[64];
    snprintf(path,sizeof path,"/proc/%d/pagemap",pid);
    return open(path,O_RDONLY|O_CLOEXEC);
}
int leaf_pfn_pair(pid_t old,pid_t fresh,const struct mapping *maps,size_t count,
                  const struct mask *masks,int physical,int census,struct counts *c)
{
    int a=pagemap(old),b=pagemap(fresh),result=-1;
    unsigned char *x=malloc(batch*page_size),*y=malloc(batch*page_size);
    if(a<0 || b<0 || !x || !y)goto done;
    result=1;
    for(size_t m=0;m<count;m++){
        size_t n=(maps[m].hi-maps[m].lo)/page_size, total=n*sizeof(uint64_t);
        uint64_t *both=malloc(2*total);
        if(!both){result=-1;break;}
        off_t off=maps[m].lo/page_size*sizeof(uint64_t);
        if(pread(a,both,total,off)!=(ssize_t)total || pread(b,both+n,total,off)!=(ssize_t)total){
            free(both);result=-1;break;
        }
        size_t first=0, pending=0;
        for(size_t i=0;i<=n;i++){
            int candidate=i<n;
            if(i<n && physical && maps[m].private_map){
                uint64_t left=both[i],right=both[n+i];
                if((left&PRESENT) && (right&PRESENT) && (left&PFN) && (left&PFN)==(right&PFN)){
                    c->shared++;candidate=0;
                } else if(maps[m].anonymous && !((left|right)&(PRESENT|SWAPPED))){
                    c->zero++;candidate=0;
                }
            }
            if(physical==2 && i<n)candidate=!candidate;
            if(candidate){
                c->candidates++;
                if(!pending)first=i;
                pending++;
            }
            if(pending && (!candidate || pending==batch)){
                uintptr_t address=maps[m].lo+first*page_size;
                size_t bytes=pending*page_size;
                if(!read_range(old,address,bytes,x) || !read_range(fresh,address,bytes,y)){
                    c->unavailable+=bytes;
                    if(!maps[m].readable)c->unread_file_guard+=bytes;
                    else c->unread_kernel+=bytes;
                    result=0;
                } else {
                    c->bytes+=bytes;
                    mask_bytes(x,address,bytes,masks);mask_bytes(y,address,bytes,masks);
                    if(memcmp(x,y,bytes)){c->different++; result=0;}
                }
                pending=0;
                if(result==0 && !census)break;
            }
        }
        free(both);
        if(result==0 && !census)break;
    }
done:
    free(x);free(y);if(a>=0)close(a);if(b>=0)close(b);return result;
}
