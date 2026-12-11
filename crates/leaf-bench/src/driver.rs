use anyhow::{Context, Result, ensure};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    io::{BufRead, BufReader, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    time::{Duration, Instant},
};

#[derive(Deserialize)]
pub(crate) struct Stages {
    #[serde(default)]
    pub(crate) trace: Vec<Value>,
    pub(crate) rasterized: Vec<usize>,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct Page {
    pub(crate) index: usize,
    pub(crate) hash: String,
    #[serde(default)]
    pub(crate) image: Option<String>,
    #[serde(default)]
    pub(crate) png: Option<String>,
}

impl PartialEq for Page {
    fn eq(&self, other: &Self) -> bool {
        self.index == other.index && self.hash == other.hash
    }
}

impl Page {
    pub(crate) fn preview(index: usize, hash: String) -> Self {
        Self {
            index,
            hash,
            image: None,
            png: None,
        }
    }
}

#[derive(Deserialize)]
pub(crate) struct Frame {
    pub(crate) timings: Stages,
    pub(super) revision: usize,
    pub(crate) pages: Vec<Page>,
    pub(crate) changed: Vec<usize>,
    pub(crate) diagnostics: Vec<Value>,
}

#[derive(Deserialize)]
#[serde(tag = "event", rename_all = "lowercase")]
pub(super) enum Event {
    Cancelled {
        revision: usize,
    },
    Frame(Frame),
    Page {
        revision: usize,
        page: usize,
        hash: String,
    },
    Visible {
        revision: usize,
        page: usize,
        hash: String,
        image: Option<String>,
    },
}

pub(crate) struct Response {
    pub(crate) frame: Frame,
    pub(crate) progress: Vec<(Page, Duration)>,
    pub(crate) elapsed: Duration,
    pub(crate) pair_elapsed: Duration,
    pub(crate) visible_elapsed: Duration,
    pub(crate) preview: Option<Page>,
}

pub(crate) fn check_preview(preview: Option<&Page>, pages: &[Page]) -> Result<()> {
    if let Some(page) = preview {
        ensure!(
            pages.iter().any(|p| p == page),
            "early page differs from completed page {page:?}"
        );
    }
    Ok(())
}

pub(crate) struct Driver {
    process: Child,
    pub(super) input: ChildStdin,
    pub(super) output: BufReader<ChildStdout>,
    pub(super) revision: usize,
    pub(super) dpi: u16,
}

impl Driver {
    pub(crate) fn start(engine: &str, project: &Path, output: &Path, dpi: u16) -> Result<Self> {
        let mut process = Command::new("/usr/bin/python3")
            .args(["spikes/driver.py", engine])
            .arg(project)
            .arg(output)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()?;
        Ok(Self {
            input: process.stdin.take().context("driver stdin")?,
            output: BufReader::new(process.stdout.take().context("driver stdout")?),
            process,
            revision: 0,
            dpi,
        })
    }

    pub(crate) fn frame(&mut self, request: &Value, visible: Option<usize>) -> Result<Response> {
        let mut request = request.clone();
        if let Some(page) = visible {
            request["visible"] = json!(page);
        }
        request["dpi"] = json!(self.dpi);
        let bytes = serde_json::to_vec(&request)?;
        let start = Instant::now();
        self.input.write_all(&bytes)?;
        self.input.write_all(b"\n")?;
        self.input.flush()?;
        self.revision += 1;
        let mut early = None;
        let mut progress = Vec::new();
        let mut line = String::new();
        loop {
            line.clear();
            ensure!(
                self.output.read_line(&mut line)? > 0,
                "driver exited before frame"
            );
            let elapsed = start.elapsed();
            match serde_json::from_str(&line)? {
                Event::Visible {
                    revision,
                    page,
                    hash,
                    image,
                } => {
                    ensure!(
                        revision == self.revision && Some(page) == visible && early.is_none(),
                        "unexpected visible event"
                    );
                    let mut preview = Page::preview(page, hash);
                    preview.image = image;
                    early = Some((preview, elapsed));
                }
                Event::Page {
                    revision,
                    page,
                    hash,
                } => {
                    ensure!(revision == self.revision, "unexpected page revision");
                    progress.push((Page::preview(page, hash), elapsed));
                }
                Event::Cancelled { .. } => anyhow::bail!("serial edit cancelled"),
                Event::Frame(frame) => {
                    for (page, _) in &progress {
                        check_preview(Some(page), &frame.pages)?;
                    }
                    let pair_elapsed = visible
                        .and_then(|p| {
                            let current = progress.iter().find(|(page, _)| page.index == p)?.1;
                            let next = progress.iter().find(|(page, _)| page.index == p + 1)?.1;
                            Some(current.max(next))
                        })
                        .unwrap_or(elapsed);
                    ensure!(frame.revision == self.revision, "unexpected frame");
                    let (preview, visible_elapsed) = early.unzip();
                    check_preview(preview.as_ref(), &frame.pages)?;
                    return Ok(Response {
                        frame,
                        progress,
                        elapsed,
                        pair_elapsed,
                        preview,
                        visible_elapsed: visible_elapsed.unwrap_or(elapsed),
                    });
                }
            }
        }
    }

    pub(crate) fn pid(&self) -> u32 {
        self.process.id()
    }

    pub(crate) fn quit(mut self) -> Result<()> {
        writeln!(self.input, "{}", json!({"op": "quit"}))?;
        ensure!(self.process.wait()?.success(), "driver quit failed");
        Ok(())
    }
}
