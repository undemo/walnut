/* Associate text from the actual display list with its delivered pixel hash. */
static void record_page_text(fz_context *ctx, fz_display_list *list, const char *hash)
{
    const char *dir = getenv("LEAF_BENCH_TEXT_DIR");
    if (!dir) return;
    char path[4096];
    snprintf(path, sizeof(path), "%s/%s.txt", dir, hash);
    fz_stext_page *page = fz_new_stext_page_from_display_list(ctx, list, NULL);
    fz_output *out = fz_new_output_with_path(ctx, path, 0);
    fz_print_stext_page_as_text(ctx, out, page);
    fz_close_output(ctx, out);
    fz_drop_output(ctx, out);
    fz_drop_stext_page(ctx, page);
}

struct glyph_writer {
    fz_device super;
    FILE *file;
};

static void write_glyphs(fz_context *ctx, fz_device *base, const fz_text *text,
                         fz_matrix matrix, fz_colorspace *cs, const float *color,
                         float alpha, fz_color_params params)
{
    FILE *file = ((struct glyph_writer *)base)->file;
    for (const fz_text_span *s = text->head; s; s = s->next)
        for (int i = 0; i < s->len; i++)
            if (s->items[i].gid >= 0)
                fprintf(file, "%s:%d\n", fz_font_name(ctx, s->font), s->items[i].gid);
}

static void record_page_glyphs(fz_context *ctx, fz_display_list *list, const char *hash)
{
    const char *dir = getenv("LEAF_BENCH_TEXT_DIR");
    if (!dir) return;
    char path[4096];
    snprintf(path, sizeof(path), "%s/%s.glyphs", dir, hash);
    struct glyph_writer *writer = (void *)fz_new_device_of_size(ctx, sizeof(*writer));
    writer->file = fopen(path, "w");
    if (!writer->file) fz_throw(ctx, FZ_ERROR_GENERIC, "cannot open glyph log");
    writer->super.fill_text = write_glyphs;
    fz_run_display_list(ctx, list, &writer->super, fz_identity, fz_infinite_rect, NULL);
    fz_close_device(ctx, &writer->super);
    fclose(writer->file);
    fz_drop_device(ctx, &writer->super);
}
