/* A location request reads a closed prefix of the current rollback-aware map. */
#include <ctype.h>
extern void leaf_save_xdv(fz_context *, txp_engine *, const char *);

static bool leaf_save_map(fz_context *ctx, ui_state *ui, const char *path,
                          int requested, int published, int minimum)
{
  fz_buffer *buffer = NULL;
  synctex_t *map = send(synctex, ui->eng, &buffer);
  if (!map || !buffer) return false;
  int pages = fz_mini(published, synctex_page_count(map));
  int page = requested > 0 ? requested : pages;
  if (page <= 0 || page > pages || pages < minimum) return false;
  int begin, end;
  synctex_page_offset(ctx, map, page - 1, &begin, &end);
  if (end < 0 || (size_t)end >= buffer->len) return false;
  unsigned char *nl = memchr(buffer->data + end, '\n', buffer->len - end);
  if (!nl) return false;
  size_t length = (size_t)(nl - buffer->data) + 1;
  FILE *file = fopen(path, "wb");
  if (!file) return false;
  bool ok = fwrite(buffer->data, 1, length, file) == length;
  return fclose(file) == 0 && ok;
}

static bool leaf_write_location(fz_context *ctx, ui_state *ui, const char *dir,
                                int page, int published, int minimum, bool complete)
{
  if (page < 0 && !complete) return false;
  char path[4096];
  snprintf(path, sizeof(path), "%s/layout.synctex", dir);
  if (!leaf_save_map(ctx, ui, path, page, published, minimum)) return false;
  if (page < 0) {
    snprintf(path, sizeof(path), "%s/layout.xdv", dir);
    fz_try(ctx) { leaf_save_xdv(ctx, ui->eng, path); }
    fz_catch(ctx) { return false; }
  }
  return true;
}

typedef struct leaf_read {
  struct leaf_read *next;
  char token[16];
  unsigned serial;
  int page, minimum;
  bool prefix;
} leaf_read;

static bool leaf_location(fz_context *ctx, vstack *stack, val cmd, leaf_read **reads)
{
  if (val_array_length(ctx, stack, cmd) != 5) return false;
  val tag = val_array_get(ctx, stack, cmd, 0);
  if (!val_is_string(tag)) return false;
  const char *command = val_as_string(ctx, stack, tag);
  bool prefix = !strcmp(command, "leaf-prefix");
  if (!prefix && strcmp(command, "leaf-location")) return false;
  val name = val_array_get(ctx, stack, cmd, 3);
  if (!val_is_string(name)) return true;
  const char *token = val_as_string(ctx, stack, name);
  if (strlen(token) != 15 || strncmp(token, "location-", 9)) return true;
  for (size_t i = 9; i < 15; i++) if (!isalnum((unsigned char)token[i])) return true;
  leaf_read *read = fz_malloc_struct(ctx, leaf_read);
  memcpy(read->token, token, sizeof(read->token));
  read->serial = val_number(ctx, val_array_get(ctx, stack, cmd, 1));
  read->page = val_number(ctx, val_array_get(ctx, stack, cmd, 2));
  read->minimum = val_number(ctx, val_array_get(ctx, stack, cmd, 4));
  read->prefix = prefix;
  read->next = *reads;
  *reads = read;
  return true;
}

/* Answer from the engine thread after rollback or page publication. A partial
 * SyncTeX sheet stays queued until the typesetter advances or is superseded. */
static void leaf_reply(fz_context *ctx, ui_state *ui, leaf_read **reads, const char *root,
                       unsigned serial, int published, int retained, bool complete)
{
  while (*reads) {
    leaf_read *r = *reads;
    char dir[4000];
    int count = r->prefix ? fz_mini(published, retained) : published;
    if (r->page == 0) count = fz_mini(count, fz_maxi(retained, r->minimum));
    bool current = r->serial == serial && (!r->prefix || r->page <= retained)
                   && snprintf(dir, sizeof(dir), "%s/%s", root, r->token) < (int)sizeof(dir)
                   && access(dir, F_OK) == 0;
    bool ok = current && leaf_write_location(ctx, ui, dir, r->page, count, r->minimum, complete);
    if (!ok && current && !complete && r->page >= 0) { reads = &r->next; continue; }
    printf("[\"leaf-location\",\"%s\",%d]\n", r->token, ok ? retained : -1);
    fflush(stdout);
    *reads = r->next;
    fz_free(ctx, r);
  }
}
