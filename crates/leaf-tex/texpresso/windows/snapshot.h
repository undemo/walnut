#pragma once
#include <stdint.h>
#include <stdbool.h>

enum { LEAF_MARKS = 24 };
extern int leaf_external_inputs;
extern bool leaf_resuming;
void leaf_boundary(int pages, int font);
void leaf_paragraph(void);
bool leaf_next_run(void);
void leaf_reset_layout(int keep_fonts);
