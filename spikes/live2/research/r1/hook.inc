#include <fcntl.h>
#include <setjmp.h>
#include <signal.h>
#include <stdio.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <sys/wait.h>
#include <unistd.h>

static jmp_buf r1_registers;
extern void r1_input_positions(char phase, int page);
static void r1_event(char event, char phase, int number, int child)
{
    struct sockaddr_un addr={.sun_family=AF_UNIX,.sun_path="/tmp/r1-events"};
    int fd=socket(AF_UNIX,SOCK_STREAM,0);
    if (fd<0 || connect(fd,(void *)&addr,sizeof(addr))) abort();
    if (dprintf(fd,"%c %c %d %d %d %d\n",event,phase,getpid(),getppid(),number,child)<0) abort();
    char ack;
    if (read(fd,&ack,1)!=1) abort();
    close(fd);
}

static char r1_phase(void)
{
    char c='-';
    int fd=open("/tmp/r1-phase",O_RDONLY);
    if(fd>=0) { if(read(fd,&c,1)!=1)c='-'; close(fd); }
    return c;
}
void r1_fork_event(char event, int child)
{
    r1_event(event,r1_phase(),0,child);
}

void r1_ship(int page)
{
    char phase=r1_phase();
    if (phase!='O' && phase!='N') return;
    r1_input_positions(phase,page);
    if (setjmp(r1_registers)!=0) abort();
    r1_event('S',phase,page,0);
    pid_t child=fork();
    if(child<0) abort();
    if(!child) {
        if (syscall(SYS_close_range, 0U, ~0U, 0)) _exit(2);
        raise(SIGSTOP); _exit(0);
    }
    int status=0;
    if(waitpid(child,&status,WUNTRACED)!=child || !WIFSTOPPED(status)) abort();
    r1_event('K',phase,page,child);
}
