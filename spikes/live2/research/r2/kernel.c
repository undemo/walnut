#define _GNU_SOURCE
#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <time.h>
#include <unistd.h>

struct buffer {char *data; size_t used,cap;};
static int add(struct buffer *b,const char *s,size_t n)
{
    if (n+1>b->cap-b->used) return -1;
    memcpy(b->data+b->used,s,n);
    b->data[b->used+n]=0; b->used+=n+1;
    return 0;
}

static int content(int dir,const char *name,char *out,size_t cap)
{
    int fd=openat(dir,name,O_RDONLY|O_CLOEXEC);
    if (fd<0) return -1;
    size_t n=0;
    while(n<cap) {
        ssize_t got=read(fd,out+n,cap-n);
        if (got<0) {close(fd); return -1;}
        if (!got) break;
        n+=(size_t)got;
    }
    close(fd);
    if(n==cap) return -1;
    out[n]=0;
    return (int)n;
}
static int ascending(const void *a,const void *b)
{
    int l=*(const int*)a,r=*(const int*)b;
    return (l>r)-(l<r);
}
static uint64_t nanos(void) {
    struct timespec t;
    clock_gettime(CLOCK_MONOTONIC,&t);
    return t.tv_sec*1000000000ULL+t.tv_nsec;
}

/* The caller supplies a stopped producer in its own benchmark process tree. */
int leaf_kernel_state(int pid,char *out,size_t cap,uint64_t *elapsed)
{
    const uint64_t start=nanos();
    struct buffer b={out,0,cap};
    char path[96],buf[16385],name[64];
    int fds[1024],count=0;
    snprintf(path,sizeof(path),"/proc/%d",pid);
    int dir=open(path,O_DIRECTORY|O_RDONLY|O_CLOEXEC);
    if (dir<0) return -1;
    int n=content(dir,"status",buf,sizeof(buf)-1);
    if(n<0) goto error;
    const char *fields[]={"SigBlk","SigIgn","SigCgt","Umask"};
    for(size_t i=0;i<sizeof(fields)/sizeof(fields[0]);i++) {
        snprintf(name,sizeof(name),"\n%s:\t",fields[i]);
        char *s=strstr(buf,name);
        if(!s) goto error;
        s+=strlen(name);
        char *end=strchr(s,'\n');
        if(!end || add(&b,fields[i],strlen(fields[i])) || add(&b,s,(size_t)(end-s))) goto error;
    }
    ssize_t len=readlinkat(dir,"cwd",buf,sizeof(buf));
    if(len<0 || (size_t)len==sizeof(buf) || add(&b,"cwd",3) || add(&b,buf,(size_t)len)) goto error;
    int listfd=openat(dir,"fd",O_DIRECTORY|O_RDONLY|O_CLOEXEC);
    if(listfd<0) goto error;
    DIR *files=fdopendir(listfd);
    if(!files) {close(listfd);goto error;}
    struct dirent *entry;
    errno=0;
    while((entry=readdir(files))) {
        if(entry->d_name[0]=='.') continue;
        if(count==(int)(sizeof(fds)/sizeof(fds[0]))) {closedir(files);goto error;}
        fds[count++]=atoi(entry->d_name);
    }
    if(errno) {closedir(files);goto error;}
    closedir(files);
    qsort(fds,count,sizeof(int),ascending);
    for(int i=0;i<count;i++) {
        snprintf(name,sizeof(name),"fd/%d",fds[i]);
        len=readlinkat(dir,name,buf,sizeof(buf));
        if(len<0 || (size_t)len==sizeof(buf) || add(&b,name,strlen(name)) || add(&b,buf,(size_t)len)) goto error;
        snprintf(name,sizeof(name),"fdinfo/%d",fds[i]);
        n=content(dir,name,buf,sizeof(buf)-1);
        if(n<0 || add(&b,buf,(size_t)n)) goto error;
    }
    close(dir); *elapsed=nanos()-start; return (int)b.used;
error:
    close(dir); return -1;
}
