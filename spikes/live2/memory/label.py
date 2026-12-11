"""Annotate allocation interiors for the separate smaps measurement build."""
from pathlib import Path

header = Path("/workspace/spikes/live2/memory/label.h").read_text()


def replace(text, anchor, replacement):
    if text.count(anchor) != 1:
        raise ValueError(anchor)
    return text.replace(anchor, replacement)


p = Path("src/engine/engine/xetex-ini.c")
arrays = {"mem": "MEM_TOP+1", "eqtb": "eqtb_top+1", "str_pool": "pool_size",
          "str_start": "max_strings", "save_stack": "save_size",
          "input_stack": "stack_size", "buffer": "buf_size", "font_info": "font_mem_size"}
calls = []
for name, size in arrays.items():
    kind = "leaf-font" if name == "font_info" else "leaf-tex-array"
    calls.append(f'    leaf_label({name}, sizeof(*{name}) * ({size}), "{kind}");')
p.write_text(header + replace(p.read_text(), "    main_control();",
                              "\n".join([*calls, "    main_control();"])))

p = Path("src/dvi/dvi_resmanager.c")
text = p.read_text()
anchor = "cell->font = fz_new_font_from_buffer(ctx, NULL, buf, index, 0);"
text = replace(text, anchor, anchor + '\n      leaf_label(buf->data, buf->len, "leaf-font");')
anchor = "cell->img = fz_new_image_from_file(ctx, filename);"
text = replace(text, anchor, anchor + """
    fz_compressed_buffer *data = fz_compressed_image_buffer(ctx, cell->img);
    if (data && data->buffer)
      leaf_label(data->buffer->data, data->buffer->len, "leaf-image");""")
p.write_text(header + text)

p = Path("src/frontend/leaf_tiles.h")
text = p.read_text()
anchor = "  old->runs = runs;"
text = replace(text, anchor, anchor + """
  if (old->pix)
    leaf_label(old->pix->samples, (size_t)old->pix->h * old->pix->stride, "leaf-pixels");""")
for ref in ("old->pix", "page->pix", "tile_pages[i].pix"):
    drop = f"fz_drop_pixmap(ctx, {ref});"
    text = text.replace(drop, f"if ({ref}) leaf_label({ref}->samples, (size_t){ref}->h * {ref}->stride, NULL);\n    {drop}")
p.write_text(header + text)

# A fixed-count control permits the same 23 XeTeX processes on both papers.
p = Path("src/frontend/engine_tex.c")
anchor = "      if (self->process_count == MAX_PROCESS)"
p.write_text(replace(p.read_text(), anchor, """      if (getenv("LEAF_PSS_MATCHED") && self->process_count == 24) {
        close_process(&self->processes[1]);
        memmove(&self->processes[1], &self->processes[2], 22 * sizeof(process_t));
        self->process_count--;
        p = get_process(self);
      }
""" + anchor))
