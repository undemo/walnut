/* Deterministic high-frequency texture for the image decoding benchmark. */
#include <stdio.h>
#include <stdint.h>
#include <jpeglib.h>

int main(int argc, char **argv)
{
    if (argc != 2) return 2;
    FILE *out = fopen(argv[1], "wb");
    if (!out) return 1;
    struct jpeg_compress_struct jpeg;
    struct jpeg_error_mgr errors;
    jpeg.err = jpeg_std_error(&errors);
    jpeg_create_compress(&jpeg);
    jpeg_stdio_dest(&jpeg, out);
    jpeg.image_width = 3000;
    jpeg.image_height = 2000;
    jpeg.input_components = 3;
    jpeg.in_color_space = JCS_RGB;
    jpeg_set_defaults(&jpeg);
    jpeg_set_quality(&jpeg, 40, TRUE);
    jpeg_start_compress(&jpeg, TRUE);
    uint32_t state = 12345;
    unsigned char samples[3000 * 3];
    JSAMPROW row = samples;
    while (jpeg.next_scanline < jpeg.image_height) {
        for (size_t i = 0; i < sizeof(samples); i++) {
            state = state * 1664525u + 1013904223u;
            samples[i] = state >> 24;
        }
        jpeg_write_scanlines(&jpeg, &row, 1);
    }
    jpeg_finish_compress(&jpeg);
    jpeg_destroy_compress(&jpeg);
    return fclose(out) != 0;
}
