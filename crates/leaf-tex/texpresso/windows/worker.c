#include "worker.h"
#include <windows.h>
#include <io.h>
#include <fcntl.h>
#include <stdio.h>
#include <stdlib.h>

bool worker_init(char *exe)
{
    wchar_t path[PATH_MAX];
    _setmode(0, _O_BINARY);
    _setmode(1, _O_BINARY);
    if (!GetModuleFileNameW(NULL, path, PATH_MAX) ||
        !WideCharToMultiByte(CP_UTF8, 0, path, -1, exe, PATH_MAX, NULL, NULL))
        return false;
    for (char *p = exe; *p; p++)
        if (*p == '\\') *p = '/';
    return true;
}

bool pipe_ready(int fd, int timeout)
{
    HANDLE pipe = (HANDLE)_get_osfhandle(fd);
    DWORD bytes;
    ULONGLONG deadline = GetTickCount64() + timeout;
    for (;;) {
        if (!PeekNamedPipe(pipe, NULL, 0, NULL, &bytes, NULL) || bytes)
            return true;
        if (GetTickCount64() >= deadline) return false;
        Sleep(1);
    }
}

worker worker_start(const char *exe, const char *document)
{
    SECURITY_ATTRIBUTES sa = {sizeof(sa), NULL, TRUE};
    STARTUPINFOEXW info = {0};
    PROCESS_INFORMATION process;
    HANDLE reader, writer;
    HANDLE error = CreateFileW(L"NUL", GENERIC_WRITE, 0, &sa, OPEN_EXISTING, 0, NULL);
    info.StartupInfo.cb = sizeof(info);
    info.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    info.StartupInfo.hStdError = error;
    if (!CreatePipe(&reader, &info.StartupInfo.hStdOutput, &sa, 0) ||
        !CreatePipe(&info.StartupInfo.hStdInput, &writer, &sa, 0))
        abort();

    HANDLE inherit[] = {info.StartupInfo.hStdInput, info.StartupInfo.hStdOutput, error};
    SIZE_T bytes = 0;
    InitializeProcThreadAttributeList(NULL, 1, 0, &bytes);
    info.lpAttributeList = malloc(bytes);
    if (!InitializeProcThreadAttributeList(info.lpAttributeList, 1, 0, &bytes) ||
        !UpdateProcThreadAttribute(info.lpAttributeList, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST,
                                   inherit, sizeof(inherit), NULL, NULL))
        abort();

    wchar_t app[4096], file[4096], args[8192];
    if (!MultiByteToWideChar(CP_UTF8, 0, exe, -1, app, 4096) ||
        !MultiByteToWideChar(CP_UTF8, 0, document, -1, file, 4096))
        abort();
    swprintf(args, 8192, L"texpresso-xetex.exe -texlive -texpresso -- \"%ls\"", file);
    if (!CreateProcessW(app, args, NULL, NULL, TRUE, EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW,
                        NULL, NULL, &info.StartupInfo, &process))
        abort();
    DeleteProcThreadAttributeList(info.lpAttributeList);
    free(info.lpAttributeList);
    CloseHandle(process.hThread);
    for (int i = 0; i < 3; i++) CloseHandle(inherit[i]);
    return (worker){
        process.hProcess,
        _open_osfhandle((intptr_t)reader, _O_BINARY | _O_RDONLY),
        _open_osfhandle((intptr_t)writer, _O_BINARY | _O_WRONLY),
    };
}

void worker_stop(worker *child)
{
    TerminateProcess(child->handle, 1);
    WaitForSingleObject(child->handle, INFINITE);
    CloseHandle(child->handle);
    _close(child->reader);
    _close(child->writer);
}
