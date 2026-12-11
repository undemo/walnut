#define _GNU_SOURCE
#include <errno.h>
#include <sys/syscall.h>
#include <unistd.h>

extern int leaf_audit_start(void);

int main(void)
{
    if (leaf_audit_start()) return 1;
    int pid=syscall(SYS_getpid);
    int tid=syscall(SYS_gettid);
    if (syscall(SYS_tgkill,pid,tid,0)) return 1;
    char unused;
    if (read(1,&unused,1)>=0 || errno!=EBADF) return 1;
    if (lseek(2,0,SEEK_CUR)<0) return 1;
    return 0;
}
