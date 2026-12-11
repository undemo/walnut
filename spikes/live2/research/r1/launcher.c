/* The listener observes only the XeTeX executable launched by this fixture. */
#define _GNU_SOURCE
#include <stddef.h>
#include <sched.h>
#include <fcntl.h>
#include <linux/filter.h>
#include <linux/seccomp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/prctl.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <unistd.h>

#define NOTIFY(n) BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K, SYS_##n, 0, 1), \
                  BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_USER_NOTIF)
int leaf_audit_start(void)
{
    struct sockaddr_un addr = {.sun_family = AF_UNIX, .sun_path = "/tmp/r1-audit"};
    int s = socket(AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);
    if (s < 0 || connect(s,(void *)&addr,sizeof(addr))) { perror("audit socket"); return 1; }
    struct sock_filter rules[] = {
        BPF_STMT(BPF_LD|BPF_W|BPF_ABS, offsetof(struct seccomp_data,nr)),
#ifdef LEAF_R3
#define IDENTITY(n) NOTIFY(n),
#define LOG_FD(n) BPF_JUMP(BPF_JMP|BPF_JEQ|BPF_K,SYS_##n,0,4), \
                  BPF_STMT(BPF_LD|BPF_W|BPF_ABS,offsetof(struct seccomp_data,args[0])), \
                  BPF_JUMP(BPF_JMP|BPF_JGT|BPF_K,2,1,0), \
                  BPF_STMT(BPF_RET|BPF_K,SECCOMP_RET_USER_NOTIF), \
                  BPF_STMT(BPF_LD|BPF_W|BPF_ABS,offsetof(struct seccomp_data,nr)),
#include "../r3a/syscalls.h"
#undef IDENTITY
#undef LOG_FD
#endif
        NOTIFY(clone),
#ifdef SYS_clone3
        NOTIFY(clone3),
#endif
        NOTIFY(mmap), NOTIFY(munmap), NOTIFY(mremap), NOTIFY(madvise), NOTIFY(brk),
        NOTIFY(mprotect), NOTIFY(remap_file_pages), NOTIFY(shmat), NOTIFY(shmdt),
        NOTIFY(process_vm_writev), BPF_STMT(BPF_RET|BPF_K, SECCOMP_RET_ALLOW)
    };
    struct sock_fprog program = {.len=sizeof(rules)/sizeof(*rules), .filter=rules};
    if (prctl(PR_SET_NO_NEW_PRIVS,1,0,0,0)) return 1;
    int fd = syscall(SYS_seccomp,SECCOMP_SET_MODE_FILTER,SECCOMP_FILTER_FLAG_NEW_LISTENER,&program);
    if (fd < 0) { perror("seccomp listener"); return 1; }
    char tag='L', control[CMSG_SPACE(sizeof(int))]={0};
    struct iovec data={&tag,1};
    struct msghdr msg={.msg_iov=&data,.msg_iovlen=1,.msg_control=control,.msg_controllen=sizeof(control)};
    struct cmsghdr *c=CMSG_FIRSTHDR(&msg);
    c->cmsg_level=SOL_SOCKET; c->cmsg_type=SCM_RIGHTS; c->cmsg_len=CMSG_LEN(sizeof(int));
    memcpy(CMSG_DATA(c),&fd,sizeof(fd));
    if (sendmsg(s,&msg,0)!=1) return 1;
    close(fd); close(s);
    return 0;
}

#ifndef LEAF_AUDIT_LIBRARY
int main(int argc, char **argv)
{
    (void)argc;
    cpu_set_t allowed;
    if (!sched_getaffinity(0,sizeof(allowed),&allowed) && CPU_COUNT(&allowed)>1) {
        for (int i=CPU_SETSIZE-1;i>=0;i--) if (CPU_ISSET(i,&allowed)) {
            CPU_CLR(i,&allowed);
            if (getenv("LEAF_R2_PIN")) {
                for (int core=0;core<i;core++) if (CPU_ISSET(core,&allowed)) {
                    CPU_ZERO(&allowed);
                    CPU_SET(core,&allowed);
                    break;
                }
            }
            if (sched_setaffinity(0,sizeof(allowed),&allowed)) return 1;
            break;
        }
    }
#ifdef LEAF_R3
    for (int logfd=1;logfd<=2;logfd++) {
        int flags=fcntl(logfd,F_GETFL);
        if(flags<0 || (flags&O_ACCMODE)!=O_WRONLY || fcntl(logfd,F_SETFL,flags|O_APPEND)<0) return 1;
    }
#endif
    if (leaf_audit_start()) {
        int indicator=open("/tmp/r1-audit-off",O_CREAT|O_WRONLY,0600);
        if (indicator>=0) close(indicator);
    }
#ifdef LEAF_R3
    const char *trace=getenv("LEAF_R3_BINDINGS");
    if (getenv("LD_PRELOAD") || setenv("LD_BIND_NOW","1",1) || setenv("TZ","UTC0",1)) return 1;
    if (trace && (setenv("LD_DEBUG_OUTPUT",trace,1) || setenv("LD_DEBUG","bindings,libs",1))) return 1;
#endif
    execv("/texpresso/r1/build/r1-xetex",argv);
    perror("r1-xetex");
    return 1;
}
#endif
