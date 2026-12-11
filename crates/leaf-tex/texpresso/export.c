/* Verify delivered RGB samples or save a QOI page as an acceptance PNG. */
#include <mupdf/fitz.h>
#include <png.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#define QOI_IMPLEMENTATION
#include "qoi.h"

static unsigned char *read_rgb(const char *path, png_image *png)
{
    const char *ext = strrchr(path, '.');
    if (ext && strcmp(ext, ".ppm") == 0) {
        FILE *file = fopen(path, "rb");
        if (!file) return NULL;
        unsigned char *rgb = NULL;
        if (fscanf(file, "P6 %u %u 255", &png->width, &png->height) == 2 &&
            fgetc(file) == '\n' && png->width && png->height) {
            size_t bytes = PNG_IMAGE_SIZE(*png);
            rgb = malloc(bytes);
            if (rgb && fread(rgb, 1, bytes, file) != bytes) {
                free(rgb);
                rgb = NULL;
            }
        }
        fclose(file);
        return rgb;
    }
    if (ext && strcmp(ext, ".qoi") == 0) {
        qoi_desc qoi;
        unsigned char *rgb = qoi_read(path, &qoi, 3);
        if (rgb) {
            png->width = qoi.width;
            png->height = qoi.height;
        }
        return rgb;
    }
    if (!png_image_begin_read_from_file(png, path)) return NULL;
    png->format = PNG_FORMAT_RGB;
    unsigned char *rgb = malloc(PNG_IMAGE_SIZE(*png));
    if (rgb && !png_image_finish_read(png, NULL, rgb, 0, NULL)) {
        free(rgb);
        return NULL;
    }
    return rgb;
}

int main(int argc, char **argv)
{
    if (argc < 3) return 2;
    int digest = strcmp(argv[1], "--digest") == 0;
    for (int arg = digest ? 2 : 1; arg < argc; arg++) {
        png_image png = {.version = PNG_IMAGE_VERSION, .format = PNG_FORMAT_RGB};
        unsigned char *rgb = read_rgb(argv[arg], &png);
        if (!rgb) {
            fprintf(stderr, "could not read %s: %s\n", argv[arg], png.message);
            return 1;
        }
        int ok;
        if (digest) {
            unsigned char hash[32];
            fz_sha256 state;
            fz_sha256_init(&state);
            fz_sha256_update(&state, rgb, PNG_IMAGE_SIZE(png));
            fz_sha256_final(&state, hash);
            printf("%ux%u-", png.width, png.height);
            for (size_t i = 0; i < sizeof hash; i++) printf("%02x", hash[i]);
            putchar('\n');
            ok = 1;
        } else {
            ok = png_image_write_to_file(&png, argv[++arg], 0, rgb, 0, NULL);
        }
        free(rgb);
        png_image_free(&png);
        if (!ok) return 1;
    }
    return 0;
}
