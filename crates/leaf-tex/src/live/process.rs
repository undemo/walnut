//! One `XeTeX` frontend and its forked checkpoints share a process group.
use super::replies::Replies;
use crate::TexError;
use rustix::{
    process::{Pid, Signal, kill_process_group},
    time::{ClockId, clock_gettime},
};
use serde_json::Value;
use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::process::CommandExt,
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
    sync::mpsc::{self, Receiver},
    thread,
};
use tempfile::TempDir;

pub(super) fn now() -> i64 {
    let t = clock_gettime(ClockId::Monotonic);
    t.tv_sec * 1_000_000_000 + t.tv_nsec
}

pub(super) struct Process {
    child: Child,
    input: mpsc::Sender<Vec<u8>>,
    pub(super) rx: Receiver<Result<Vec<Value>, TexError>>,
    pub(super) output: std::sync::Arc<TempDir>,
    pub(super) serial: u32,
    pub(super) replies: Replies,
    suspended: bool,
}

impl Process {
    pub(super) fn start(
        root: &Path,
        dpi: u16,
        visible: usize,
        cursor: Option<(&str, usize)>,
    ) -> Result<Self, TexError> {
        let output = tempfile::tempdir_in("/dev/shm")?;
        fs::create_dir(output.path().join("1"))?;
        let mut cmd = command(root, output.path(), dpi, visible, cursor);
        let mut child = cmd.spawn()?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| TexError::Live("missing stdout".into()))?;
        let input = child
            .stdin
            .take()
            .ok_or_else(|| TexError::Live("missing stdin".into()))?;
        let (tx, rx) = mpsc::channel();
        let input = writer(input, tx.clone());
        let replies = Replies::default();
        reader(stdout, tx, replies.clone());
        Ok(Self {
            child,
            replies,
            input,
            rx,
            output: std::sync::Arc::new(output),
            serial: 1,
            suspended: false,
        })
    }
    pub(super) fn send(&mut self, cmd: &Value) -> Result<u32, TexError> {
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
    fn signal(&self, signal: Signal) {
        if let Ok(raw) = i32::try_from(self.child.id())
            && let Some(pid) = Pid::from_raw(raw)
        {
            let _ = kill_process_group(pid, signal);
        }
    }
    pub(super) fn suspend(&mut self) {
        self.suspended = true;
        self.signal(Signal::STOP);
    }
    pub(super) fn pid(&self) -> u32 {
        self.child.id()
    }
}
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
    let mut cmd = Command::new(
        std::env::var_os("LEAF_TEXPRESSO")
            .unwrap_or_else(|| "/texpresso/live2/build/texpresso".into()),
    );
    cmd.args(["-texlive", "-json", "-lines", "main.tex"])
        .current_dir(root)
        .process_group(0)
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
    mut pipe: ChildStdin,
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
    stdout: std::process::ChildStdout,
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
