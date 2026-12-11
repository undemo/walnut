static FILE *r2_front_file(const char *dir, int phase, int page, const char *category)
{
  char name[512];
  if (snprintf(name,sizeof(name),"%s/%c-%d-%s",dir,phase,page,category)>=(int)sizeof(name)) abort();
  FILE *f=fopen(name,"wb");
  if (!f) abort();
  return f;
}

static void r2_cell(FILE *f, filecell_t *cell, int slot)
{
  fileentry_t *e=cell->entry;
  fprintf(f,"%d %d %d\n",slot,cell->snap,e!=NULL);
  if (!e) return;
  fprintf(f,"%zu %s %d %d %d %d %d %d %d\n",strlen(e->path),e->path,
          e->saved.level,e->saved.snap,e->seen,e->cursor_fence,
          e->debug_rollback_invalidation,e->promised,e->edit_data_from_convergence);
}

static void r2_front(struct tex_engine *self, int page)
{
  const char *dir=getenv("LEAF_R2_FRONT");
  if (!dir) return;
  FILE *marker=fopen("/tmp/r1-phase","r");
  if (!marker) return;
  int phase=fgetc(marker);
  fclose(marker);
  if (phase!='O' && phase!='N') return;
  FILE *f=r2_front_file(dir,phase,page,"table");
  for (int i=0;i<MAX_FILES;i++) r2_cell(f,&self->st.table[i],i);
  r2_cell(f,&self->st.stdout,-1); r2_cell(f,&self->st.document,-2);
  r2_cell(f,&self->st.synctex,-3); r2_cell(f,&self->st.log,-4);
  if (fclose(f)) abort();
  f=r2_front_file(dir,phase,page,"fences");
  fprintf(f,"%d\n",self->fence_pos);
  for (int i=0;i<=self->fence_pos;i++)
    fprintf(f,"%d %s\n",self->fences[i].position,self->fences[i].entry->path);
  if (fclose(f)) abort();
  f=r2_front_file(dir,phase,page,"trace");
  int count=get_process(self)->trace_len;
  for (int i=0;i<count;i++) {
    trace_entry_t *t=&self->trace[i];
    fprintf(f,"%d %d %s\n",t->time,t->seen,t->entry->path);
  }
  if (fclose(f)) abort();
}
