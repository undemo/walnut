//! The frontend and its workers live in a single Unix process group or Windows job.
#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub(super) use windows::now;

use super::replies::Replies;
use crate::{TexError, resources::Resources};
#[cfg(unix)]
use rustix::{
    process::{Pid, Signal, kill_process_group},
    time::{ClockId, clock_gettime},
};
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
};
use tempfile::TempDir;

#[cfg(unix)]
use std::{os::unix::process::CommandExt, process::Child};

pub(super) fn temp_root() -> std::path::PathBuf {
    #[cfg(target_os = "linux")]
    return "/dev/shm".into();
    #[cfg(not(target_os = "linux"))]
    std::env::temp_dir()
}

#[cfg(unix)]
pub(super) fn now() -> i64 {
    let t = clock_gettime(ClockId::Monotonic);
    t.tv_sec * 1_000_000_000 + t.tv_nsec
}

pub(super) struct Process {
    #[cfg(unix)]
    child: Child,
    #[cfg(windows)]
    _job: windows::Job,
    input: mpsc::Sender<Vec<u8>>,
    pub(super) rx: Receiver<Result<Vec<Value>, TexError>>,
    pub(super) output: std::sync::Arc<TempDir>,
    pub(super) serial: u32,
    pub(super) resources: std::sync::Arc<Resources>,
    pub(super) replies: Replies,
    #[cfg(unix)]
    suspended: bool,
}

impl Process {
    pub(super) fn start(
        root: &Path,
        dpi: u16,
        visible: usize,
        cursor: Option<(&str, usize)>,
    ) -> Result<Self, TexError> {
        let output = tempfile::tempdir_in(temp_root())?;
        fs::create_dir(output.path().join("1"))?;
        let resources = std::sync::Arc::new(Resources::open()?);
        let mut cmd = command(root, output.path(), dpi, visible, cursor);
        resources.configure(&mut cmd);
        #[cfg(unix)]
        let (child, input, stdout) = {
            let mut child = cmd.spawn()?;
            let stdout = child
                .stdout
                .take()
                .ok_or_else(|| TexError::Live("missing stdout".into()))?;
            let input = child
                .stdin
                .take()
                .ok_or_else(|| TexError::Live("missing stdin".into()))?;
            (child, input, stdout)
        };
        #[cfg(windows)]
        let (job, input, stdout) = windows::start(&cmd, root)?;
        let (tx, rx) = mpsc::channel();
        let input = writer(input, tx.clone());
        let replies = Replies::default();
        reader(stdout, tx, replies.clone());
        Ok(Self {
            #[cfg(unix)]
            child,
            #[cfg(windows)]
            _job: job,
            replies,
            input,
            rx,
            output: std::sync::Arc::new(output),
            serial: 1,
            resources,
            #[cfg(unix)]
            suspended: false,
        })
    }
    pub(super) fn send(&mut self, cmd: &Value) -> Result<u32, TexError> {
        #[cfg(unix)]
        if self.suspended {
            self.signal(Signal::CONT);
            self.suspended = false;
        }
        self.serial += 1;
        fs::create_dir(self.output.path().join(self.serial.to_string()))?;
        self.request(cmd)?;
        Ok(self.serial)
    }
    pub(super) fn request(&self, cmd: &Value) -> Result<(), TexError> {
        let mut bytes = serde_json::to_vec(cmd)?;
        bytes.push(b'\n');
        self.input
            .send(bytes)
            .map_err(|_| TexError::Live("engine input closed".into()))
    }
    #[cfg(unix)]
    fn signal(&self, signal: Signal) {
        if let Ok(raw) = i32::try_from(self.child.id())
            && let Some(pid) = Pid::from_raw(raw)
        {
            let _ = kill_process_group(pid, signal);
        }
    }
    #[cfg(unix)]
    pub(super) fn suspend(&mut self) {
        self.suspended = true;
        self.signal(Signal::STOP);
    }
    #[cfg(all(windows, test))]
    pub(super) fn pid(&self) -> u32 {
        self._job.pid
    }
    #[cfg(unix)]
    pub(super) fn pid(&self) -> u32 {
        self.child.id()
    }
}
#[cfg(unix)]
impl Drop for Process {
    fn drop(&mut self) {
        // No checkpoint can be resumed once its owning session starts teardown.
        if std::env::var_os("LEAF_CHECKPOINT_ACCOUNTING").is_some_and(|value| value == "1") {
            let _ = fs::remove_file(self.output.path().join("checkpoint-pids"));
        }
        self.signal(Signal::KILL);
        let _ = self.child.wait();
    }
}

fn command(
    root: &Path,
    output: &Path,
    dpi: u16,
    visible: usize,
    cursor: Option<(&str, usize)>,
) -> Command {
    #[cfg(target_os = "linux")]
    let default = "/texpresso/live2/build/texpresso";
    #[cfg(all(unix, not(target_os = "linux")))]
    let default = "texpresso";
    #[cfg(windows)]
    let default = "texpresso.exe";
    let mut cmd =
        Command::new(std::env::var_os("LEAF_TEXPRESSO").unwrap_or_else(|| default.into()));
    #[cfg(unix)]
    cmd.process_group(0);
    cmd.args(["-texlive", "-json", "-lines", "main.tex"])
        .current_dir(root)
        .env("SDL_VIDEODRIVER", "dummy")
        .env("LEAF_TILES", "1")
        .env("LEAF_QOI", "1")
        .env("LEAF_PROGRESSIVE", "1")
        .env("LEAF_EXPORT_DIR", output)
        .env("LEAF_VISIBLE_PAGE", visible.to_string())
        .env("LEAF_DPI", dpi.to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    if let Some((path, offset)) = cursor {
        cmd.env("LEAF_CURSOR_PATH", path)
            .env("LEAF_CURSOR_BYTE", offset.to_string());
    }
    cmd
}

fn writer(
    mut pipe: impl Write + Send + 'static,
    errors: mpsc::Sender<Result<Vec<Value>, TexError>>,
) -> mpsc::Sender<Vec<u8>> {
    // A stalled child may stop consuming a full pipe. Keep cancellation and the
    // watchdog on the session thread while this thread waits for kernel IO.
    let (tx, rx) = mpsc::channel::<Vec<u8>>();
    thread::spawn(move || {
        for bytes in rx {
            if let Err(e) = pipe.write_all(&bytes) {
                let _ = errors.send(Err(e.into()));
                return;
            }
        }
    });
    tx
}

fn reader(
    stdout: impl std::io::Read + Send + 'static,
    tx: mpsc::Sender<Result<Vec<Value>, TexError>>,
    replies: Replies,
) {
    thread::spawn(move || {
        for line in BufReader::new(stdout).lines() {
            let event: Result<Vec<Value>, TexError> = line
                .map_err(TexError::from)
                .and_then(|s| Ok(serde_json::from_str(&s)?));
            if event.as_ref().is_ok_and(|e| replies.deliver(e)) {
                continue;
            }
            if tx.send(event).is_err() {
                break;
            }
        }
        replies.close();
        let _ = tx.send(Err(TexError::Live("engine output closed".into())));
    });
}
