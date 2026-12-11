/* Check resolved dynamic relocations in the engine after eager ELF binding. */
#define _GNU_SOURCE
#include <dlfcn.h>
#include <elf.h>
#include <link.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static const char *const clocks[] = {"clock_gettime","clock_gettime64","__clock_gettime64",
    "clock_getres","gettimeofday","time","timespec_get","timespec_getres","clock","ftime"};

static int clock_name(const char *name)
{
    for (size_t i=0;i<sizeof clocks/sizeof *clocks;i++)
        if (strcmp(name,clocks[i])==0) return 1;
    return 0;
}

static void check_rela(const struct dl_phdr_info *obj, const ElfW(Rela) *rel, size_t size,
                       const ElfW(Sym) *sym, const char *names, ElfW(Addr) main_base)
{
    for (size_t i=0;i<size/sizeof(*rel);i++) {
        ElfW(Xword) index=ELF64_R_SYM(rel[i].r_info);
        if (!index || !clock_name(names+sym[index].st_name)) continue;
        ElfW(Xword) kind=ELF64_R_TYPE(rel[i].r_info);
        if (kind!=R_AARCH64_JUMP_SLOT && kind!=R_AARCH64_GLOB_DAT && kind!=R_AARCH64_ABS64)
            abort();
        void *target=*(void **)(obj->dlpi_addr+rel[i].r_offset);
        Dl_info owner;
        if (!dladdr(target,&owner) || (ElfW(Addr))owner.dli_fbase!=main_base) {
            fprintf(stderr,"unfrozen clock relocation in %s: %s\n",obj->dlpi_name,names+sym[index].st_name);
            _Exit(2);
        }
    }
}

static int check_object(struct dl_phdr_info *obj, size_t size, void *base)
{
    (void)size;
    if (!*obj->dlpi_name) *(ElfW(Addr) *)base=obj->dlpi_addr;
    if (strstr(obj->dlpi_name,"linux-vdso")) return 0;
    const ElfW(Dyn) *dyn=NULL;
    for (size_t i=0;i<obj->dlpi_phnum;i++)
        if (obj->dlpi_phdr[i].p_type==PT_DYNAMIC)
            dyn=(void *)(obj->dlpi_addr+obj->dlpi_phdr[i].p_vaddr);
    const ElfW(Rela) *rela=NULL,*plt=NULL;
    const ElfW(Sym) *sym=NULL;
    const char *names=NULL;
    size_t rela_bytes=0,plt_bytes=0;
    for (;dyn && dyn->d_tag!=DT_NULL;dyn++) {
        switch (dyn->d_tag) {
        case DT_RELA: rela=(void *)dyn->d_un.d_ptr;break;
        case DT_RELASZ: rela_bytes=dyn->d_un.d_val;break;
        case DT_JMPREL: plt=(void *)dyn->d_un.d_ptr;break;
        case DT_PLTRELSZ: plt_bytes=dyn->d_un.d_val;break;
        case DT_SYMTAB: sym=(void *)dyn->d_un.d_ptr;break;
        case DT_STRTAB: names=(void *)dyn->d_un.d_ptr;break;
        }
    }
    check_rela(obj,rela,rela_bytes,sym,names,*(ElfW(Addr) *)base);
    check_rela(obj,plt,plt_bytes,sym,names,*(ElfW(Addr) *)base);
    return 0;
}

void leaf_check_clock_bindings(void)
{
    ElfW(Addr) base=0;
    dl_iterate_phdr(check_object,&base);
}

__attribute__((constructor)) static void check_at_start(void) { leaf_check_clock_bindings(); }
