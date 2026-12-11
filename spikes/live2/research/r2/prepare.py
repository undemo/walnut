"""Add observation points only to the separately built research XeTeX."""
from pathlib import Path

def edit(file, before, after):
    path=Path(file)
    text=path.read_text()
    assert text.count(before)==1,(file,before)
    path.write_text(text.replace(before,after))

f="src/engine/engine/xetex-shipout.c"
edit(f,"static jmp_buf r1_registers;",'''static jmp_buf r1_registers;
static volatile uintptr_t r2_sync_sp;
''')
edit(f,"void r1_ship(int page)","__attribute__((noinline)) void r1_ship(int page)")
edit(f,"    if (setjmp(r1_registers)",'''    uintptr_t here;
    __asm__ volatile("mov %0, sp" : "=r"(here));
    r2_sync_sp=here;
    if (setjmp(r1_registers)''')
edit(f,"static volatile uintptr_t r2_sync_sp;",'''static volatile uintptr_t r2_sync_sp;
const unsigned r2_input_width=sizeof(input_state_t), r2_nest_width=sizeof(list_state_record);
''')
p="src/engine/main/texpresso_protocol.c"
edit(p,"txp_client *txp_connect(FILE *file)",'''const unsigned r2_protocol_bytes=sizeof(txp_client);
txp_client *txp_connect(FILE *file)''')
edit(f,"static volatile uintptr_t r2_sync_sp;","""#include <pthread.h>
static volatile uintptr_t r2_sync_sp, r2_thread;""")
edit(f,"    r2_sync_sp=here;","    r2_sync_sp=here;\n    r2_thread=(uintptr_t)pthread_self();")
front="src/frontend/engine_tex.c"
helper=(Path(__file__).parent/"front.inc").read_text()
edit(front,"static void answer_query(fz_context *ctx, struct tex_engine *self, query_t *q)\n{",helper+"\nstatic void answer_query(fz_context *ctx, struct tex_engine *self, query_t *q)\n{")
edit(front,"        if (opage < npage && getenv(\"LEAF_EXPORT_DIR\"))","        if (opage < npage) r2_front(self,npage);\n        if (opage < npage && getenv(\"LEAF_EXPORT_DIR\"))")
edit(f,"#include <pthread.h>","""#include <pthread.h>
#include <sys/rseq.h>
static volatile uintptr_t r2_rseq, r2_frame;""")
edit(f,"    r2_thread=(uintptr_t)pthread_self();","""    r2_thread=(uintptr_t)pthread_self();
    r2_rseq=(uintptr_t)__builtin_thread_pointer()+__rseq_offset;
    r2_frame=(uintptr_t)__builtin_frame_address(0);""")
import os
if os.getenv("LEAF_R2_NEUTRAL"):
    edit(f,'    if (dprintf(fd,"%c %c %d %d %d %d\\n",event,phase,getpid(),getppid(),number,child)<0) abort();',"""    int msg[]={event,'P',getpid(),getppid(),number,child};
    if (write(fd,msg,sizeof(msg))!=sizeof(msg)) abort();""")
    edit(f,"    char phase=r1_phase();","    char phase=access(\"/tmp/r2-capture\",F_OK)==0 ? 'O' : '-';")
    edit(f,"r1_event(event,r1_phase(),0,child);","r1_event(event,'P',0,child);")
    protocol=Path(p).read_text().replace("    io->generation += 1;","    r2_invalidate_inputs();").replace("  io->generation += 1;","  r2_invalidate_inputs();").replace("  client->generation += 1;","  (void)client; r2_invalidate_inputs();")
    Path(p).write_text("extern void r2_invalidate_inputs(void);\n"+protocol)
    edit("src/engine/main/main.c","void r1_input_positions(char phase, int page)",'''void r2_invalidate_inputs(void)
{
  for (size_t i=0;i<sizeof(r1_inputs)/sizeof(r1_inputs[0]);i++)
    if (r1_inputs[i]) r1_inputs[i]->generation=-1;
}

void r1_input_positions(char phase, int page)''')
if os.getenv("LEAF_R2_DEAD_TEST"):
    edit(f,"__attribute__((noinline)) void r1_ship(int page)",'''static __attribute__((noinline)) void r2_tail_control(void)
{
    unsigned char value=0;
    int fd=open("/tmp/r2-dead-test",O_RDONLY);
    if (fd<0) return;
    if (read(fd,&value,1)!=1 || close(fd)) abort();
    volatile unsigned char scratch[2048];
    for (size_t i=0;i<sizeof(scratch);i++) scratch[i]=value;
    if (input_ptr+2<stack_size) input_stack[input_ptr+2].synctex_tag=value;
}
__attribute__((noinline)) void r1_ship(int page)''')
    edit(f,"    r1_input_positions(phase,page);","    r1_input_positions(phase,page);\n    r2_tail_control();")
