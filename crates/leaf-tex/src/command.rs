use crate::{CancelToken, TexError};
use std::{
    io::{Read, Seek},
    os::unix::process::CommandExt,
    path::Path,
    process::{Command, Stdio},
    thread::sleep,
    time::Duration,
};

pub(super) fn background(
    program: &str,
    args: &[&str],
    cwd: &Path,
    cancel: &CancelToken,
) -> Result<String, TexError> {
    execute(program, args, cwd, cancel, true)
}

pub fn run(
    program: &str,
    args: &[&str],
    cwd: &Path,
    cancel: &CancelToken,
) -> Result<String, TexError> {
    execute(program, args, cwd, cancel, false)
}

fn execute(
    program: &str,
    args: &[&str],
    cwd: &Path,
    cancel: &CancelToken,
    background: bool,
) -> Result<String, TexError> {
    cancel.check()?;
    let mut log = tempfile::tempfile()?;
    let mut child = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .env("SOURCE_DATE_EPOCH", "1704067200")
        .stdin(Stdio::null())
        .process_group(0)
        .stdout(log.try_clone()?)
        .stderr(log.try_clone()?)
        .spawn()?;
    if background
        && let Ok(id) = i32::try_from(child.id())
        && let Some(pid) = rustix::process::Pid::from_raw(id)
    {
        let _ = rustix::process::setpriority_pgrp(Some(pid), 19);
    }
    let status = wait(&mut child, cancel)?;
    log.rewind()?;
    let mut message = String::new();
    log.read_to_string(&mut message)?;
    if status.success() {
        Ok(message)
    } else if program == "tectonic" {
        Err(TexError::Compiler(message))
    } else {
        Err(TexError::Render(message))
    }
}

fn wait(
    child: &mut std::process::Child,
    cancel: &CancelToken,
) -> Result<std::process::ExitStatus, TexError> {
    loop {
        if let Some(status) = child.try_wait()? {
            return Ok(status);
        }
        if cancel.check().is_err() {
            if let Some(group) = i32::try_from(child.id())
                .ok()
                .and_then(rustix::process::Pid::from_raw)
            {
                let _ = rustix::process::kill_process_group(group, rustix::process::Signal::KILL);
            }
            child.wait()?;
            return Err(TexError::Cancelled);
        }
        sleep(Duration::from_millis(5));
    }
}
