#include <stddef.h>
#include <stdio.h>
#include <time.h>
#include <jpeglib.h>

/* Linked into the diagnostic frontend only. libmupdf calls libjpeg through
 * these symbols when it expands an image while drawing a display list. */
long long leaf_jpeg_ns;
static long long stamp(void)
{
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC, &t);
    return (long long)t.tv_sec * 1000000000 + t.tv_nsec;
}

extern int __real_jpeg_read_header(j_decompress_ptr, boolean);
int __wrap_jpeg_read_header(j_decompress_ptr image, boolean require)
{
    long long t = stamp();
    int value = __real_jpeg_read_header(image, require);
    leaf_jpeg_ns += stamp() - t;
    return value;
}

extern boolean __real_jpeg_start_decompress(j_decompress_ptr);
boolean __wrap_jpeg_start_decompress(j_decompress_ptr image)
{
    long long t = stamp();
    boolean value = __real_jpeg_start_decompress(image);
    leaf_jpeg_ns += stamp() - t;
    return value;
}

extern JDIMENSION __real_jpeg_read_scanlines(j_decompress_ptr, JSAMPARRAY, JDIMENSION);
JDIMENSION __wrap_jpeg_read_scanlines(j_decompress_ptr image, JSAMPARRAY rows, JDIMENSION count)
{
    long long t = stamp();
    JDIMENSION value = __real_jpeg_read_scanlines(image, rows, count);
    leaf_jpeg_ns += stamp() - t;
    return value;
}

extern boolean __real_jpeg_finish_decompress(j_decompress_ptr);
boolean __wrap_jpeg_finish_decompress(j_decompress_ptr image)
{
    long long t = stamp();
    boolean value = __real_jpeg_finish_decompress(image);
    leaf_jpeg_ns += stamp() - t;
    return value;
}
