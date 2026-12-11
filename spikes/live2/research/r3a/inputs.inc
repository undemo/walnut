/* Capture mutable frontend inputs as they exist at this shipout, before
   consulting any later read by the new branch. Immutable files in the
   benchmark directory are shared for the lifetime of this edit. */
static void r3_inputs(struct tex_engine *self, const char *dir, int phase, int page)
{
  FILE *out = r2_front_file(dir, phase, page, "inputs");
  for (int i = 0;;) {
    fileentry_t *entry = filesystem_scan(self->fs, &i);
    if (!entry) break;
    fz_buffer *data = entry_data(entry);
    if (!data || (!entry->saved.data && !entry->edit_data)) continue;
    uint64_t lengths[] = {strlen(entry->path), data->len};
    if (fwrite(lengths, sizeof(lengths), 1, out) != 1 ||
        fwrite(entry->path, 1, lengths[0], out) != lengths[0] ||
        fwrite(data->data, 1, data->len, out) != data->len) abort();
  }
  if (fclose(out)) abort();
}
