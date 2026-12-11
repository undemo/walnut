"""Observed kernel identity and both ends of the actual TeXpresso channel."""
from pathlib import Path

def edit(file,before,after):
    p=Path(file);s=p.read_text()
    assert s.count(before)==1,(file,before)
    p.write_text(s.replace(before,after))
f="src/engine/engine/xetex-shipout.c"
edit(f,"__attribute__((noinline)) void r1_ship(int page)","__attribute__((noinline)) void leaf_sync(int page)")
edit(f,"  r1_ship(total_pages);","  leaf_sync(total_pages);")
edit(f,"int msg[]={event,'P',getpid(),getppid(),number,child};","int msg[]={event,'P',0,0,number,child};")
edit(f,"raise(SIGSTOP); _exit(0);","r1_event('H','P',page,0); _exit(0);")

f="src/engine/main/fork.c"
edit(f,'#include <errno.h>','#include <errno.h>\n#include <fcntl.h>\n#include <sys/stat.h>')
anchor="  r1_fork_event('F',0);"
edit(f,anchor,'''  struct stat peer, engine;
  if (fstat(sockets[0], &peer) || fstat(sockets[1], &engine)) abort();
  uint64_t record[]={(uint64_t)fd,peer.st_ino,engine.st_ino};
  int pair_log=open("/tmp/r3-socket-pairs",O_WRONLY|O_APPEND|O_CREAT|O_CLOEXEC,0600);
  if (pair_log<0 || write(pair_log,record,sizeof(record))!=sizeof(record) || close(pair_log)) abort();
'''+anchor)

f="src/frontend/engine_tex.c"
anchor='  FILE *f=r2_front_file(dir,phase,page,"table");'
edit(f,anchor,'''  FILE *ch=r2_front_file(dir,phase,page,"channel");
  for (int i=0;i<self->process_count;i++) {
    process_t *p=&self->processes[i];
    struct stat st;
    int type=0, queue=-1;
    socklen_t size=sizeof(type);
    if(fstat(p->fd,&st) || getsockopt(p->fd,SOL_SOCKET,SO_TYPE,&type,&size) ||
       ioctl(p->fd,FIONREAD,&queue)) abort();
    fprintf(ch,"%d %d %d %llu %d %d\\n",p==get_process(self),p->pid,p->fd,
            (unsigned long long)st.st_ino,type,queue);
  }
  if (fclose(ch)) abort();
'''+anchor)
edit(f,'#include <time.h>','#include <time.h>\n#include <sys/ioctl.h>')
f="src/engine/engine/xetex-shipout.c"
edit(f,"    int msg[]={event,'P',0,0,number,child};",'''    extern void r3_queue(int *,int *);
    int incoming=0,outgoing=0;
    if (event=='S') r3_queue(&incoming,&outgoing);
    int msg[]={event,'P',incoming,outgoing,number,child};''')
edit(f,"    char ack;",'''    if (event=='S') {
        if (close(fd)) abort();
        const char *pipe_fd=getenv("LEAF_R3_ACK_FD");
        char release;
        if (!pipe_fd || read(atoi(pipe_fd),&release,1)!=1) abort();
        return;
    }
    char ack;''')
p=Path("src/engine/main/texpresso_protocol.c")
p.write_text(p.read_text()+'''
#include <sys/ioctl.h>
#include <linux/sockios.h>
extern txp_client *texpresso;
void r3_queue(int *in, int *out)
{
  int fd=fileno(texpresso->file);
  if (ioctl(fd,FIONREAD,in) || ioctl(fd,SIOCOUTQ,out)) abort();
}
''')

f="src/frontend/engine_tex.c"
anchor="static void r2_front(struct tex_engine *self, int page)"
edit(f,anchor,(Path(__file__).with_name("inputs.inc")).read_text()+"\n"+anchor)
anchor="  FILE *ch=r2_front_file(dir,phase,page,\"channel\");"
edit(f,anchor,"  r3_inputs(self, dir, phase, page);\n"+anchor)

root=Path(__file__).resolve().parent
for source in ("inputs.c","clock-bindings.c"):
    (Path("src/engine/main")/("leaf-"+source)).write_bytes((root/source).read_bytes())
edit("src/engine/dpx/dpx-dpxfile.c","int _fd = mkstemp(tmp);",
     "extern int leaf_temp_file(char *);\n        int _fd = leaf_temp_file(tmp);")
edit("src/engine/engine/xetex-texmfmp.c","localtime (&source_date_epoch)","gmtime (&source_date_epoch)")
edit("src/engine/engine/xetex-texmfmp.c","*localtime(&t)","*gmtime(&t)")
p=Path("src/engine/Makefile")
exports="clock_gettime clock_getres gettimeofday time timespec_get timespec_getres clock ftime".split()
edit(str(p),"$(_LD) -o $@ $^ $(LDFLAGS)","$(_LD) -o $@ $^ $(LDFLAGS) -Wl,-z,now "+
     " ".join("-Wl,--export-dynamic-symbol="+name for name in exports))
