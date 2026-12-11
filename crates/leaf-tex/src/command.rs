use crate::{CancelToken, TexError};
use std::{
    io::{Read, Seek},
    path::Path,
    process::{Command, Stdio},
    thread::sleep,
    time::Duration,
};

pub fn run(
    program: &str,
    args: &[&str],
    cwd: &Path,
    cancel: &CancelToken,
) -> Result<String, TexError> {
    cancel.check()?;
    let mut log = tempfile::tempfile()?;
    let mut child = Command::new(program)
        .args(args)
        .current_dir(cwd)
        .env("SOURCE_DATE_EPOCH", "1704067200")
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(log.try_clone()?)
        .spawn()?;
    let status = loop {
        if let Some(status) = child.try_wait()? {
            break status;
        }
        if cancel.check().is_err() {
            child.kill()?;
            child.wait()?;
            return Err(TexError::Cancelled);
        }
        sleep(Duration::from_millis(5));
    };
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
