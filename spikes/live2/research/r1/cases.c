/* A live ancestor and an unchanged sibling retain the comparison reference. */
#define _GNU_SOURCE
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/mman.h>
#include <sys/syscall.h>
#include <sys/wait.h>
#include <unistd.h>
extern int leaf_audit_start(void);

static void sync_byte(int fd,int send)
{
    char c='x';
    if ((send?write(fd,&c,1):read(fd,&c,1))!=1) abort();
}

static void change(const char *op, unsigned char *p, size_t sz, int file)
{
    if (!strcmp(op,"discard") || !strcmp(op,"free") || !strcmp(op,"remove") || !strcmp(op,"failed-remove")) {
        int advice=!strcmp(op,"free")?MADV_FREE:(!strcmp(op,"remove") || !strcmp(op,"failed-remove"))?MADV_REMOVE:MADV_DONTNEED;
        int rc=madvise(p,sz,advice);
        if ((!strcmp(op,"failed-remove") && !rc) || (strcmp(op,"failed-remove") && rc)) _exit(2);
    } else if (!strcmp(op,"unmap") || !strcmp(op,"fixed") || !strcmp(op,"private-file")) {
        if(!strcmp(op,"unmap") && munmap(p,sz)) _exit(2);
        int mapped_file=!strcmp(op,"private-file")?file:-1;
        int flags=MAP_FIXED|MAP_PRIVATE|(mapped_file<0?MAP_ANONYMOUS:0);
        if (mmap(p,sz,PROT_READ|PROT_WRITE,flags,mapped_file,0)!=p) _exit(2);
    } else if (!strcmp(op,"move") || !strcmp(op,"grow")) {
        size_t newsize=!strcmp(op,"grow")?2*sz:sz;
        if(mremap(p+3*sz,sz,newsize,MREMAP_FIXED|MREMAP_MAYMOVE,p)!=p) _exit(2);
    } else if (!strcmp(op,"brk")) {
        if ((uintptr_t)syscall(SYS_brk,p)!=(uintptr_t)p ||
            (uintptr_t)syscall(SYS_brk,p+sz)!=(uintptr_t)p+sz) _exit(2);
    }
    volatile unsigned char observed=*p;
    (void)observed;
}

int main(int argc,char **argv)
{
    if(argc!=2) return 2;
    int r[2],go[2];
    if(pipe(r)||pipe(go))return 1;
    size_t sz=sysconf(_SC_PAGESIZE);
    int fd=memfd_create("fixture",MFD_CLOEXEC);
    if(fd<0 || ftruncate(fd,2*sz))return 1;
    unsigned char *base=mmap(NULL,7*sz,PROT_NONE,MAP_PRIVATE|MAP_ANONYMOUS,-1,0);
    if(base==MAP_FAILED)return 1;
    unsigned char *p=base+sz;
    if(mprotect(p,sz,PROT_READ|PROT_WRITE) || mprotect(p+3*sz,sz,PROT_READ|PROT_WRITE))return 1;
    p[0]=73; p[3*sz]=19;
    if(!strcmp(argv[1],"private-file")) {
        if(mmap(p,sz,PROT_READ|PROT_WRITE,MAP_FIXED|MAP_PRIVATE,fd,0)!=p)return 1;
        p[0]=73;
    }
    if(!strcmp(argv[1],"remove")) {
        if(mmap(p,sz,PROT_READ|PROT_WRITE,MAP_FIXED|MAP_SHARED,fd,0)!=p)return 1;
        p[0]=73;
    }
    if(leaf_audit_start())return 1;
    if(!strcmp(argv[1],"brk")) {
        uintptr_t cur=(uintptr_t)syscall(SYS_brk,0);
        p=(void *)((cur+sz-1)&~(sz-1));
        if((uintptr_t)syscall(SYS_brk,p+sz)!=(uintptr_t)p+sz)return 1;
        *p=73;
    }
    pid_t s=fork();
    if(s<0)return 1;
    if(!s) {
        pid_t old=fork();
        if(old<0)_exit(2);
        if(!old) { sync_byte(r[1],1);sync_byte(go[0],0);_exit(0); }
        sync_byte(r[0],0);
        pid_t fresh=fork();
        if(fresh<0)_exit(2);
        if(!fresh) { change(argv[1],p,sz,fd);sync_byte(r[1],1);sync_byte(go[0],0);_exit(0); }
        sync_byte(r[0],0);
        /* A parent's stack buffer avoids libc allocations in the brk fixture. */
        char msg[192];
        int n=snprintf(msg,sizeof(msg),"%d %d %d %llu\n",getpid(),old,fresh,(unsigned long long)(uintptr_t)p);
        if(write(1,msg,n)!=n)_exit(2);
        sync_byte(0,0);
        sync_byte(go[1],1);sync_byte(go[1],1);
        int a,b;waitpid(old,&a,0);waitpid(fresh,&b,0);_exit(a||b);
    }
    int status;waitpid(s,&status,0);return status!=0;
}
