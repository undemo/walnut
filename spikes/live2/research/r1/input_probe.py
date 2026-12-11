from pathlib import Path
p=Path('/texpresso/r1/src/frontend/engine_tex.c')
s=p.read_text().replace('#include <time.h>','#include <time.h>\n#include <xxhash.h>',1)
s=s.replace("  int r1_checkpoint;","  int r1_checkpoint;\n  unsigned r1_open_sequence, r1_open_id[MAX_FILES];")
s=s.replace("      check_fid(q->open.fid);","      check_fid(q->open.fid);\n      self->r1_open_id[q->open.fid] = ++self->r1_open_sequence;")
anchor="        memmove(channel_get_buffer(self->c, n), data->data + q->read.pos, n);"
assert anchor in s
s=s.replace(anchor,'''        FILE *phase = fopen("/tmp/r1-phase", "r");
        if (phase) {
          int c = fgetc(phase);
          fclose(phase);
          FILE *reads = fopen("/tmp/r1-input", "a");
          if (!reads) abort();
          FILE *payload = fopen("/tmp/r1-input.bin","ab");
          if (!payload || fseek(payload,0,SEEK_END)) abort();
          long begin = ftell(payload);
          if (begin < 0 || fwrite(data->data+q->read.pos,1,n,payload)!=(size_t)n) abort();
          fclose(payload);
          fprintf(reads,"%c\\t%d\\t%u\\t%d\\t%zd\\t%ld\\t%s\\n",c,
                  incdvi_page_count(self->dvi),self->r1_open_id[q->read.fid],
                  q->read.pos,n,begin,e->path);
          fclose(reads);
        }
'''+anchor)
helper = r"""
static void r1_file_event(struct tex_engine *self, int id, int tag, const char *path)
{
  FILE *phase=fopen("/tmp/r1-phase","r");
  if (!phase) return;
  int c=fgetc(phase);
  fclose(phase);
  FILE *log=fopen("/tmp/r1-input","a");
  if (!log) abort();
  fprintf(log,"%c\t%d\t%u\t0\t%d\t0\t%s\n",c,
          incdvi_page_count(self->dvi),self->r1_open_id[id],tag,path);
  fclose(log);
}
"""
anchor="static process_t *get_process("
assert anchor in s
s=s.replace(anchor,helper+"\n"+anchor,1)
anchor="      self->r1_open_id[q->open.fid] = ++self->r1_open_sequence;"
s=s.replace(anchor,anchor+'\n      r1_file_event(self,q->open.fid,q->tag==Q_OPRD ? -1 : -2,q->open.path);')
anchor="      if (e == NULL) mabort();"
start=s.index("case Q_CLOS:")
at=s.index(anchor,start)+len(anchor)
s=s[:at]+'\n      r1_file_event(self,q->clos.fid,-3,e->path);'+s[at:]
p.write_text(s)

p=Path('/texpresso/r1/src/engine/main/main.c')
s=p.read_text()
anchor='static txp_input *input_as_txp('
probe=r'''
static txp_input *r1_inputs[sizeof(allocated) * 8];
static unsigned char r1_edited[sizeof(allocated) * 8];

void r1_input_positions(char phase, int page)
{
  FILE *f = fopen("/tmp/r1-positions","a");
  if (!f) abort();
  fprintf(f,"%c %d",phase,page);
  for (size_t i=0; i<sizeof(r1_inputs)/sizeof(r1_inputs[0]); i++) {
    txp_input *in=r1_inputs[i];
    if (in) fprintf(f," %zu,%u,%d",i,(unsigned)r1_edited[i],in->file_pos+in->buf_pos);
  }
  if (fputc('\n',f)==EOF || fclose(f)) abort();
}
'''
assert anchor in s
s=s.replace(anchor,probe+'\n'+anchor,1)
anchor='      input->generation = txp_generation(texpresso);'
extra=r'''
      const char *edited=getenv("LEAF_R1_EDITED");
      size_t n=edited ? strlen(edited) : 0, length=strlen(last_open);
      r1_edited[id]=n && length>=n && !strcmp(last_open+length-n,edited)
                    && (n==length || last_open[length-n-1]=='/');
      r1_inputs[id]=input;
'''
assert anchor in s
s=s.replace(anchor,anchor+extra,1)
anchor='    release_id(input->id);'
assert anchor in s
p.write_text(s.replace(anchor,'    r1_inputs[input->id]=NULL;\n'+anchor,1))
