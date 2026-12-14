#include "providers.h"

// This build uses the TeX Live file database exclusively.
bool tectonic_available(void) { return false; }
bool tectonic_has_file(const char *name) { return false; }
FILE *tectonic_get_file(const char *name) { return NULL; }
const char *tectonic_get_file_path(const char *name) { return NULL; }
void tectonic_record_version(FILE *file) {}
bool tectonic_check_version(FILE *file) { return false; }
