use crate::{CancelToken, TexError};
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::{
    io::{Read, Seek},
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
    execute(program, args, cwd, cancel, true, None)
}

pub fn run(
    program: &str,
    args: &[&str],
    cwd: &Path,
    cancel: &CancelToken,
) -> Result<String, TexError> {
    execute(program, args, cwd, cancel, false, None)
}

pub(super) fn execute(
    program: &str,
    args: &[&str],
    cwd: &Path,
    cancel: &CancelToken,
    background: bool,
    resources: Option<&crate::resources::Resources>,
) -> Result<String, TexError> {
    cancel.check()?;
    let mut log = tempfile::tempfile()?;
    #[cfg(unix)]
    let mut command = Command::new(program);
    #[cfg(unix)]
    command.process_group(0);
    #[cfg(windows)]
    let mut command = windows_command(program, background);
    if let Some(view) = resources {
        view.configure(&mut command);
    }
    let mut child = command
        .args(args)
        .current_dir(cwd)
        .env("SOURCE_DATE_EPOCH", "1704067200")
        .stdin(Stdio::null())
        .stdout(log.try_clone()?)
        .stderr(log.try_clone()?)
        .spawn()?;
    #[cfg(unix)]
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

#[cfg(windows)]
fn windows_command(program: &str, background: bool) -> Command {
    use std::{env, os::windows::process::CommandExt};
    use windows_sys::Win32::System::Threading::{BELOW_NORMAL_PRIORITY_CLASS, CREATE_NO_WINDOW};

    let path = env::var_os(format!("LEAF_{}", program.to_ascii_uppercase()));
    let mut command = Command::new(path.unwrap_or_else(|| program.into()));
    let priority = if background {
        BELOW_NORMAL_PRIORITY_CLASS
    } else {
        0
    };
    command.creation_flags(CREATE_NO_WINDOW | priority);
    command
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
            #[cfg(unix)]
            if let Some(group) = i32::try_from(child.id())
                .ok()
                .and_then(rustix::process::Pid::from_raw)
            {
                let _ = rustix::process::kill_process_group(group, rustix::process::Signal::KILL);
            }
            #[cfg(windows)]
            child.kill()?;
            child.wait()?;
            return Err(TexError::Cancelled);
        }
        sleep(Duration::from_millis(5));
    }
}
