/* The typesetter uses civil time from SOURCE_DATE_EPOCH and zero elapsed time.
   The driver and the comparison worker continue using the real monotonic clock. */
#define _GNU_SOURCE
#include <errno.h>
#include <fcntl.h>
#include <inttypes.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include <sys/timeb.h>
#include <time.h>
#include <unistd.h>

static time_t epoch(void)
{
    const char *value = getenv("SOURCE_DATE_EPOCH");
    if (!value) return 946684800;
    char *end;
    int saved = errno;
    errno = 0;
    intmax_t parsed = strtoimax(value, &end, 10);
    if (errno || end == value || *end || parsed < 0 || parsed > INT32_MAX) {
        fputs("SOURCE_DATE_EPOCH is outside the XeTeX seconds range\n", stderr);
        _exit(2);
    }
    errno = saved;
    return (time_t)parsed;
}

int clock_gettime(clockid_t id, struct timespec *result)
{
    result->tv_nsec = 0;
    switch (id) {
    case CLOCK_REALTIME:
    case CLOCK_REALTIME_COARSE:
    case CLOCK_REALTIME_ALARM:
    case CLOCK_TAI:
        result->tv_sec = epoch(); return 0;
    case CLOCK_MONOTONIC:
    case CLOCK_MONOTONIC_COARSE:
    case CLOCK_MONOTONIC_RAW:
    case CLOCK_BOOTTIME:
    case CLOCK_BOOTTIME_ALARM:
    case CLOCK_PROCESS_CPUTIME_ID:
    case CLOCK_THREAD_CPUTIME_ID:
        result->tv_sec = 0; return 0;
    default:
        errno = EINVAL; return -1;
    }
}

int clock_getres(clockid_t id, struct timespec *result)
{
    struct timespec unused;
    if (clock_gettime(id, &unused)) return -1;
    if (result) *result = (struct timespec){.tv_nsec = 1};
    return 0;
}

int gettimeofday(struct timeval *result, void *timezone)
{
    result->tv_sec = epoch();
    result->tv_usec = 0;
    if (timezone) memset(timezone, 0, sizeof(struct timezone));
    return 0;
}

time_t time(time_t *result)
{
    time_t now = epoch();
    if (result) *result = now;
    return now;
}

int timespec_get(struct timespec *result, int base)
{
    return base == TIME_UTC && clock_gettime(CLOCK_REALTIME, result) == 0 ? base : 0;
}

int timespec_getres(struct timespec *result, int base)
{
    return base == TIME_UTC && clock_getres(CLOCK_REALTIME, result) == 0 ? base : 0;
}

clock_t clock(void) { return 0; }

int ftime(struct timeb *result)
{
    *result = (struct timeb){.time = epoch()};
    return 0;
}

/* The caller owns a session-private temporary directory. O_EXCL preserves
   normal temporary-file creation semantics if a name already exists. */
int leaf_temp_file(char *name)
{
    static unsigned int sequence;
    size_t len = strlen(name);
    if (len < 6 || strcmp(name+len-6,"XXXXXX")) { errno = EINVAL; return -1; }
    while (sequence < 0x1000000U) {
        snprintf(name+len-6,7,"%06x",sequence++);
        int fd = open(name,O_RDWR | O_EXCL | O_CREAT | O_CLOEXEC,0600);
        if (fd >= 0 || errno != EEXIST) return fd;
    }
    errno = EEXIST;
    return -1;
}
