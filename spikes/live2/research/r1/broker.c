#define _GNU_SOURCE
#include <errno.h>
#include <linux/seccomp.h>
#include <stdio.h>
#include <string.h>
#include <sys/ioctl.h>
#include <sys/syscall.h>
#include <unistd.h>

static const char *name(int nr)
{
#define CASE(n) case SYS_##n: return #n
    switch (nr) {
#ifdef LEAF_R3
#define IDENTITY(n) case SYS_##n: return "identity." #n;
#define LOG_FD(n) case SYS_##n: return "logfd." #n;
#include "../r3a/syscalls.h"
#undef IDENTITY
#undef LOG_FD
#endif
        CASE(clone);
#ifdef SYS_clone3
        CASE(clone3);
#endif
        CASE(mmap); CASE(munmap); CASE(mremap); CASE(madvise);
        CASE(brk); CASE(mprotect); CASE(remap_file_pages); CASE(shmat); CASE(shmdt);
        CASE(process_vm_writev); default: return "unsupported"; }
}

int main(void)
{
    struct seccomp_notif req;
    setvbuf(stdout, NULL, _IOLBF, 0);
    for (;;) {
        req=(struct seccomp_notif){0};
        if (ioctl(STDIN_FILENO,SECCOMP_IOCTL_NOTIF_RECV,&req)<0) {
            if (errno==EINTR || errno==ENOENT) continue;
            return 1;
        }
        char path[64],line[256],task[32]="unknown";
        unsigned parent=0, group=0;
        snprintf(path,sizeof(path),"/proc/%u/status",req.pid);
        FILE *info=fopen(path,"r");
        if (info) {
            while (fgets(line,sizeof(line),info)) {
                if (!strncmp(line,"PPid:",5)) sscanf(line+5,"%u",&parent);
                if (!strncmp(line,"Tgid:",5)) sscanf(line+5,"%u",&group);
                if (!strncmp(line,"Name:",5)) sscanf(line+5,"%31s",task);
            }
            fclose(info);
        }
        printf("%u %u %u %s %s",req.pid,group,parent,task,name(req.data.nr));
        for(int i=0;i<6;i++) printf(" %llu",(unsigned long long)req.data.args[i]);
        putchar('\n');
        struct seccomp_notif_resp res={.id=req.id,.flags=SECCOMP_USER_NOTIF_FLAG_CONTINUE};
#ifdef LEAF_R3
        if (req.data.nr==SYS_clock_gettime || req.data.nr==SYS_gettimeofday ||
            req.data.nr==SYS_clock_getres) {
            res.flags=0;
            res.error=-EPERM;
        }
#endif
        if (ioctl(STDIN_FILENO,SECCOMP_IOCTL_NOTIF_SEND,&res)<0 && errno!=ENOENT) return 1;
    }
}
