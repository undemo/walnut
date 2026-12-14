#include <windows.h>
#include <stdlib.h>
#include <string.h>
#include <xxhash.h>
#include <zlib.h>
#include "snapshot.h"
#include "texpresso_protocol.h"

extern txp_client *texpresso;
extern void *leaf_layout_save(void);
extern void leaf_layout_load(void *);
extern void leaf_layout_drop(void *);

int leaf_external_inputs;
bool leaf_resuming;

enum { CHUNK = 65536, BUCKETS = 4096 };

// A pinned allocation keeps its address even when a later branch frees it.
// The allocator, the wire protocol and library internals are outside the image.
typedef struct allocation {
    struct allocation *next;
    void *ptr;
    size_t size;
    unsigned pins;
    bool live;
} allocation;

static allocation *heap[BUCKETS];

static allocation **lookup(void *ptr)
{
    allocation **slot = &heap[((uintptr_t)ptr >> 4) % BUCKETS];
    while (*slot && (*slot)->ptr != ptr) slot = &(*slot)->next;
    return slot;
}

void *leaf_calloc(size_t count, size_t size)
{
    void *ptr = calloc(count, size);
    if (!ptr) abort();
    allocation *a = malloc(sizeof(*a));
    *a = (allocation){.ptr = ptr, .size = count * size, .live = true};
    *lookup(ptr) = a;
    return ptr;
}

static void collect(allocation *a)
{
    if (!a->live && !a->pins) {
        *lookup(a->ptr) = a->next;
        free(a->ptr);
        free(a);
    }
}

void leaf_free(void *ptr)
{
    if (!ptr) return;
    allocation *a = *lookup(ptr);
    if (!a) {
        free(ptr);
        return;
    }
    a->live = false;
    collect(a);
}

void *leaf_realloc(void *ptr, size_t size)
{
    if (!ptr) return leaf_calloc(1, size);
    allocation *a = *lookup(ptr);
    if (!a) return realloc(ptr, size);
    void *copy = leaf_calloc(1, size);
    memcpy(copy, ptr, size < a->size ? size : a->size);
    leaf_free(ptr);
    return copy;
}

char *leaf_strdup(const char *s)
{
    size_t len = strlen(s) + 1;
    return memcpy(leaf_calloc(1, len), s, len);
}

typedef struct block {
    struct block *next;
    uint64_t hash;
    unsigned refs, size, packed;
    unsigned char data[];
} block;

typedef struct region {
    struct region *next;
    allocation *owner;
    unsigned char *start;
    size_t size;
    block *blocks[];
} region;

typedef struct {
    uint32_t id;
    int pages, font;
    void *layout;
    region *regions;
} image;

static block *pool[BUCKETS];
static image marks[LEAF_MARKS];
static unsigned count, serial;
static size_t used, budget;
static bool paragraph;

static void unpack(block *b, unsigned char *dst, size_t len)
{
    if (!b) {
        memset(dst, 0, len);
    } else if (b->packed == len) {
        memcpy(dst, b->data, len);
    } else {
        uLongf n = len;
        if (uncompress(dst, &n, b->data, b->packed) != Z_OK || n != len) abort();
    }
}

static block *intern(const unsigned char *src, unsigned len)
{
    static unsigned char scratch[CHUNK], zero[CHUNK];
    if (!memcmp(src, zero, len)) return NULL;
    uint64_t hash = XXH3_64bits(src, len);
    block **bucket = &pool[hash % BUCKETS];
    for (block *b = *bucket; b; b = b->next) {
        if (b->hash != hash || b->size != len) continue;
        unpack(b, scratch, len);
        if (!memcmp(scratch, src, len)) {
            b->refs++;
            return b;
        }
    }
    uLongf n = len;
    if (len >= 256 && compress2(scratch, &n, src, len, Z_BEST_SPEED) == Z_OK && n < len)
        src = scratch;
    else
        n = len;
    block *b = malloc(sizeof(*b) + n);
    *b = (block){*bucket, hash, 1, len, n};
    memcpy(b->data, src, n);
    used += sizeof(*b) + n;
    return *bucket = b;
}

static void release(block *b)
{
    if (!b || --b->refs) return;
    block **slot = &pool[b->hash % BUCKETS];
    while (*slot != b) slot = &(*slot)->next;
    *slot = b->next;
    used -= sizeof(*b) + b->packed;
    free(b);
}

static size_t region_bytes(size_t size)
{
    return sizeof(region) + (size + CHUNK - 1) / CHUNK * sizeof(block *);
}

static void capture(image *img, allocation *owner, unsigned char *start, size_t size)
{
    region *r = malloc(region_bytes(size));
    *r = (region){img->regions, owner, start, size};
    img->regions = r;
    used += region_bytes(size);
    if (owner) owner->pins++;
    for (size_t i = 0; i < size; i += CHUNK)
        r->blocks[i / CHUNK] = intern(start + i, size - i < CHUNK ? size - i : CHUNK);
}

static void discard(image img)
{
    leaf_layout_drop(img.layout);
    while (img.regions) {
        region *r = img.regions;
        img.regions = r->next;
        if (r->owner) {
            r->owner->pins--;
            collect(r->owner);
        }
        for (size_t i = 0; i < r->size; i += CHUNK)
            release(r->blocks[i / CHUNK]);
        used -= region_bytes(r->size);
        free(r);
    }
}

// Only the engine C objects are relabelled by objcopy. This includes function
// statics such as the SyncTeX recorder, but never CRT or C++ library state.
static void capture_globals(image *img)
{
    unsigned char *base = (unsigned char *)GetModuleHandleW(NULL);
    IMAGE_NT_HEADERS *nt = (void *)(base + ((IMAGE_DOS_HEADER *)base)->e_lfanew);
    IMAGE_SECTION_HEADER *section = IMAGE_FIRST_SECTION(nt);
    int found = 0;
    for (int i = 0; i < nt->FileHeader.NumberOfSections; i++, section++) {
        if (!memcmp(section->Name, ".txpd", 6) || !memcmp(section->Name, ".txpb", 6)) {
            capture(img, NULL, base + section->VirtualAddress, section->Misc.VirtualSize);
            found++;
        }
    }
    if (found != 2) abort();
}

void leaf_paragraph(void)
{
    paragraph = true;
}

void leaf_boundary(int pages, int font)
{
    if (!texpresso) return;
    if (leaf_resuming) {
        leaf_resuming = false;
        return;
    }
    if (leaf_external_inputs || (count && !paragraph && marks[count-1].pages == pages))
        return;
    paragraph = false;
    if (!serial) {
        const char *mib = getenv("LEAF_SNAPSHOT_BUDGET_MIB");
        budget = (mib ? strtoul(mib, NULL, 10) : 64) * 1024 * 1024;
    }
    if (!budget) return;
    txp_flush(texpresso);
    leaf_reset_layout(font);
    image img = {++serial, pages, font, leaf_layout_save(), NULL};
    capture_globals(&img);
    for (int i = 0; i < BUCKETS; i++)
        for (allocation *a = heap[i]; a; a = a->next)
            if (a->live) capture(&img, a, a->ptr, a->size);

    while (count && (count == LEAF_MARKS || used > budget)) {
        discard(marks[0]);
        memmove(marks, marks + 1, --count * sizeof(image));
    }
    if (used > budget) {
        discard(img);
        budget = 0;
        txp_mark(texpresso, 0, serial + 1);
        return;
    }
    marks[count++] = img;
    txp_mark(texpresso, img.id, marks[0].id);
}

bool leaf_next_run(void)
{
    if (!texpresso) return false;
    uint32_t id = txp_idle(texpresso);
    while (count && marks[count-1].id != id) discard(marks[--count]);
    if (!count) abort();
    image *img = &marks[count-1];
    leaf_reset_layout(img->font);
    leaf_layout_load(img->layout);
    for (int i = 0; i < BUCKETS; i++) {
        for (allocation *a = heap[i], *next; a; a = next) {
            next = a->next;
            a->live = false;
            collect(a);
        }
    }
    for (region *r = img->regions; r; r = r->next) {
        if (r->owner) r->owner->live = true;
        for (size_t i = 0; i < r->size; i += CHUNK) {
            size_t n = r->size - i;
            unpack(r->blocks[i / CHUNK], r->start + i, n < CHUNK ? n : CHUNK);
        }
    }
    paragraph = false;
    leaf_resuming = true;
    txp_loaded(texpresso, id);
    return true;
}
