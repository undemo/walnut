use std::{
    collections::BTreeMap,
    ffi::{OsStr, OsString},
    fs::File,
    io::{self, PipeReader, PipeWriter},
    mem::size_of_val,
    os::windows::{
        ffi::OsStrExt,
        io::{AsRawHandle, FromRawHandle, OwnedHandle},
    },
    path::Path,
    process::Command,
    ptr::{null, null_mut},
};
use windows_sys::Win32::{
    Foundation::{CloseHandle, HANDLE_FLAG_INHERIT, SetHandleInformation},
    System::{
        JobObjects::*,
        Performance::{QueryPerformanceCounter, QueryPerformanceFrequency},
        Threading::*,
    },
};

pub(crate) fn now() -> i64 {
    let (mut ticks, mut freq) = (0, 0);
    unsafe {
        QueryPerformanceFrequency(&raw mut freq);
        QueryPerformanceCounter(&raw mut ticks);
    }
    ticks / freq * 1_000_000_000 + ticks % freq * 1_000_000_000 / freq
}

fn check(ok: i32) -> io::Result<()> {
    if ok == 0 {
        return Err(io::Error::last_os_error());
    }
    Ok(())
}

pub(super) struct Job {
    handle: OwnedHandle,
    #[cfg(test)]
    pub(super) pid: u32,
}

impl Job {
    fn create_handle() -> io::Result<OwnedHandle> {
        let mut limits = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        limits.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        unsafe {
            let handle = CreateJobObjectW(null(), null());
            if handle.is_null() {
                return Err(io::Error::last_os_error());
            }
            let job = OwnedHandle::from_raw_handle(handle);
            check(SetInformationJobObject(
                handle,
                JobObjectExtendedLimitInformation,
                (&raw const limits).cast(),
                size_of_val(&limits) as u32,
            ))?;
            Ok(job)
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        let handle = self.handle.as_raw_handle();
        let mut info = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // Release the revision directory only after the last writer has exited.
        unsafe {
            if TerminateJobObject(handle, 1) == 0 {
                return;
            }
            while QueryInformationJobObject(
                handle,
                JobObjectBasicAccountingInformation,
                (&raw mut info).cast(),
                size_of_val(&info) as u32,
                null_mut(),
            ) != 0
                && info.ActiveProcesses != 0
            {
                std::thread::sleep(std::time::Duration::from_millis(1));
            }
        }
    }
}

fn wide(s: &OsStr) -> Vec<u16> {
    s.encode_wide().chain([0]).collect()
}

fn environment(cmd: &Command) -> Vec<u16> {
    let mut vars = BTreeMap::new();
    for (key, value) in std::env::vars_os().chain(
        cmd.get_envs()
            .filter_map(|(k, v)| v.map(|v| (k.to_owned(), v.to_owned()))),
    ) {
        vars.insert(key.to_string_lossy().to_uppercase(), (key, value));
    }
    let mut block = Vec::new();
    for (mut key, value) in vars.into_values() {
        key.push("=");
        key.push(value);
        block.extend(wide(&key));
    }
    block.push(0);
    block
}

pub(super) fn start(cmd: &Command, root: &Path) -> io::Result<(Job, PipeWriter, PipeReader)> {
    let handle = Job::create_handle()?;
    let (stdin, input) = io::pipe()?;
    let (output, stdout) = io::pipe()?;
    let stderr = File::options().write(true).open("NUL")?;
    let handles = [
        stdin.as_raw_handle(),
        stdout.as_raw_handle(),
        stderr.as_raw_handle(),
    ];
    let jobs = [handle.as_raw_handle()];
    let mut line = OsString::from("\"");
    line.push(cmd.get_program());
    line.push("\"");
    // All arguments are fixed ASCII switches and the mirror's main.tex.
    for arg in cmd.get_args() {
        line.push(" ");
        line.push(arg);
    }
    let mut startup = STARTUPINFOEXW::default();
    startup.StartupInfo.cb = size_of_val(&startup) as u32;
    startup.StartupInfo.dwFlags = STARTF_USESTDHANDLES;
    startup.StartupInfo.hStdInput = handles[0];
    startup.StartupInfo.hStdOutput = handles[1];
    startup.StartupInfo.hStdError = handles[2];
    let mut process = PROCESS_INFORMATION::default();

    // Both lists and their backing handles stay alive until CreateProcessW returns.
    // JOB_LIST assigns the group before the first instruction of the frontend.
    unsafe {
        for handle in handles {
            check(SetHandleInformation(
                handle,
                HANDLE_FLAG_INHERIT,
                HANDLE_FLAG_INHERIT,
            ))?;
        }
        let mut bytes = 0;
        InitializeProcThreadAttributeList(null_mut(), 2, 0, &raw mut bytes);
        let mut storage = vec![0_usize; bytes.div_ceil(size_of::<usize>())];
        let attrs = storage.as_mut_ptr().cast();
        check(InitializeProcThreadAttributeList(
            attrs,
            2,
            0,
            &raw mut bytes,
        ))?;
        startup.lpAttributeList = attrs;
        let mut launch = || {
            for (key, list) in [
                (PROC_THREAD_ATTRIBUTE_HANDLE_LIST, handles.as_slice()),
                (PROC_THREAD_ATTRIBUTE_JOB_LIST, jobs.as_slice()),
            ] {
                check(UpdateProcThreadAttribute(
                    attrs,
                    0,
                    key as usize,
                    list.as_ptr().cast(),
                    size_of_val(list),
                    null_mut(),
                    null(),
                ))?;
            }
            check(CreateProcessW(
                null(),
                wide(&line).as_mut_ptr(),
                null(),
                null(),
                1,
                CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT,
                environment(cmd).as_ptr().cast(),
                wide(root.as_os_str()).as_ptr(),
                &raw const startup.StartupInfo,
                &raw mut process,
            ))
        };
        let result = launch();
        DeleteProcThreadAttributeList(attrs);
        result?;
        CloseHandle(process.hThread);
        CloseHandle(process.hProcess);
    }
    let job = Job {
        handle,
        #[cfg(test)]
        pid: process.dwProcessId,
    };
    Ok((job, input, output))
}
