use crate::{
    Message,
    pages::{Pages, index},
};
use anyhow::{Context, Result, ensure};
use base64::{Engine as _, engine::general_purpose::STANDARD};
use rustix::{
    process::{Pid, Signal, kill_process_group},
    time::{ClockId, clock_gettime},
};
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, VecDeque},
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::process::CommandExt,
    path::Path,
    process::{Child, ChildStdin, Command, Stdio},
};
use std::{sync::mpsc::Sender, thread};

pub(crate) fn lever(name: &str) -> bool {
    std::env::var("LEAF_LIVE2_LEVERS")
        .unwrap_or_else(|_| "l3,l4,l5".into())
        .split(',')
        .any(|s| s == name)
}

pub(crate) fn now() -> i64 {
    let time = clock_gettime(ClockId::Monotonic);
    time.tv_sec * 1_000_000_000 + time.tv_nsec
}

pub(crate) struct Engine {
    process: Child,
    input: ChildStdin,
    pending: VecDeque<i64>,
    sent: usize,
    pages: Pages,
    images: tempfile::TempDir,
    opened: BTreeSet<String>,
    extension: &'static str,
    log: Vec<String>,
    first_error: Option<usize>,
    revision_failed: bool,
    pub(crate) dpi: u64,
}

impl Engine {
    pub(crate) fn start(
        root: &Path,
        tmp: &Path,
        visible: u64,
        dpi: u64,
        received: i64,
        tx: Sender<Result<Message>>,
    ) -> Result<Self> {
        let qoi = lever("l5");
        let images = tempfile::tempdir_in(if qoi { Path::new("/dev/shm") } else { tmp })?;
        fs::create_dir(images.path().join("1"))?;
        let mut command = Command::new(
            std::env::var_os("LEAF_TEXPRESSO")
                .unwrap_or_else(|| "/texpresso/live2/build/texpresso".into()),
        );
        if qoi {
            command.env("LEAF_TILES", "1").env("LEAF_QOI", "1");
        }
        if lever("l4") {
            command.env("LEAF_PROGRESSIVE", "1");
        }
        let mut process = command
            .args(["-texlive", "-json", "-lines", "main.tex"])
            .current_dir(root)
            .env("SDL_VIDEODRIVER", "dummy")
            .env("LEAF_EXPORT_DIR", images.path())
            .env("LEAF_VISIBLE_PAGE", visible.to_string())
            .env("LEAF_DPI", dpi.to_string())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(fs::File::create(tmp.join("texpresso.log"))?)
            .process_group(0)
            .spawn()?;
        let stdout = process.stdout.take().context("engine stdout")?;
        thread::spawn(move || {
            let read = || -> Result<()> {
                for line in BufReader::new(stdout).lines() {
                    tx.send(Ok(Message::Engine(serde_json::from_str(&line?)?)))?;
                }
                anyhow::bail!("TeXpresso stream closed")
            };
            if let Err(e) = read() {
                let _ = tx.send(Err(e));
            }
        });
        Ok(Self {
            input: process.stdin.take().context("engine stdin")?,
            pages: Pages::new(images.path(), if qoi { "qoi" } else { "png" }, received)?,
            pending: VecDeque::new(),
            sent: 1,
            images,
            opened: BTreeSet::new(),
            extension: if qoi { "qoi" } else { "png" },
            process,
            log: Vec::new(),
            first_error: None,
            revision_failed: false,
            dpi,
        })
    }

    pub(crate) fn change(
        &mut self,
        request: &Value,
        source: &str,
        visible: u64,
        received: i64,
    ) -> Result<()> {
        let path = request["path"].as_str().context("edit path")?;
        let mut fence = -1;
        if lever("l3")
            && let Some(cursor) = request
                .get("cursor")
                .or(request.get("from"))
                .and_then(Value::as_u64)
        {
            let prefix = source
                .get(..usize::try_from(cursor)?)
                .context("invalid cursor")?;
            let start = prefix.rfind("\n\n").map_or(0, |p| p + 2);
            fence = i64::try_from(start)?;
        }
        let cmd =
            if self.extension == "qoi" && request["op"] == "change" && self.opened.contains(path) {
                json!([
                    "change",
                    path,
                    request["start_byte"],
                    request["remove_bytes"],
                    request["delta"],
                    visible,
                    fence
                ])
            } else {
                json!(["open-base64", path, STANDARD.encode(source), visible, fence])
            };
        self.opened.insert(path.to_owned());
        self.sent += 1;
        fs::create_dir(self.images.path().join(self.sent.to_string()))?;
        self.pending.push_back(received);
        writeln!(self.input, "{cmd}")?;
        self.input.flush()?;
        Ok(())
    }

    pub(crate) fn event(&mut self, event: &[Value]) -> Result<()> {
        let tag = event
            .first()
            .and_then(Value::as_str)
            .context("missing engine event")?;
        let publish = self.first_error.is_none() && !self.revision_failed;
        match tag {
            "append-lines" if event[1] == "out" => {
                for line in event[2..].iter().filter_map(Value::as_str) {
                    if line.trim_start().starts_with('!') {
                        self.first_error.get_or_insert(self.log.len());
                        self.revision_failed = true;
                    }
                    self.log.push(line.to_owned());
                }
            }
            "truncate-lines" if event[1] == "out" => {
                self.log.truncate(index(&event[2])?);
                self.first_error = self.first_error.filter(|&i| i < self.log.len());
            }
            "leaf-command" => {
                let revision = index(&event[2])?;
                ensure!(
                    revision == self.pages.revision + 1,
                    "unexpected command sequence"
                );
                fs::remove_dir_all(self.images.path().join(self.pages.revision.to_string()))?;
                self.pages.begin(
                    revision,
                    self.pending.pop_front().context("unsolicited command")?,
                )?;
                self.revision_failed = false;
                self.pages.trace.push(json!(event));
            }
            "leaf-pixels" if publish => self.pages.raw_preview(
                &self.images.path().join(self.pages.revision.to_string()),
                event,
            )?,
            "leaf-reuse" => self.pages.reuse(index(&event[1])?)?,
            "leaf-render" => self.pages.render(
                &self.images.path().join(self.pages.revision.to_string()),
                event,
            )?,
            "leaf-page" if publish => {
                self.pages
                    .publish(index(&event[1])?, event[2] == true, true)?;
            }
            "leaf-visible" if publish => self.pages.publish(index(&event[1])?, true, false)?,
            "leaf-frame" => self
                .pages
                .finish(index(&event[1])?, index(&event[2])?, &self.log)?,
            name if name.starts_with("leaf-") => self.pages.trace.push(json!(event)),
            _ => {}
        }
        Ok(())
    }
}

impl Drop for Engine {
    fn drop(&mut self) {
        if let Some(pid) = i32::try_from(self.process.id())
            .ok()
            .and_then(Pid::from_raw)
        {
            let _ = kill_process_group(pid, Signal::TERM);
        }
        let _ = self.process.wait();
    }
}
