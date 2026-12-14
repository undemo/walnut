#pragma once
#include <stdbool.h>
#include <limits.h>

typedef struct {
    void *handle;
    int reader, writer;
} worker;

bool worker_init(char *exe);
bool pipe_ready(int fd, int timeout);
worker worker_start(const char *exe, const char *document);
void worker_stop(worker *child);
