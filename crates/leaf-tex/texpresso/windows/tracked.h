#pragma once
#include <stdlib.h>
#include <string.h>
#include "snapshot.h"

void *leaf_calloc(size_t count, size_t size);
void *leaf_realloc(void *ptr, size_t size);
char *leaf_strdup(const char *s);
void leaf_free(void *ptr);

// Only the C engine and its logical streams own restorable allocations.
#define malloc(n) leaf_calloc(1, n)
#define calloc leaf_calloc
#define realloc leaf_realloc
#define strdup leaf_strdup
#define free leaf_free
