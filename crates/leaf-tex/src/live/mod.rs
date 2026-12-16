//! Incremental `XeTeX` sessions. Project revisions are independent of child process IDs.
mod batch;
mod events;
mod files;
mod location;
pub use location::{FrozenLocation, LocationRequest};
mod page;
mod process;
mod promotion;
mod publication;
mod replies;
mod updates;

use crate::{
    CancelToken, TexError,
    engine::{PreviewEngine, PreviewFrame},
};
use files::Project;
use leaf_core::FileChange;
pub use page::LivePage;
use process::Process;
pub use promotion::Candidate;
use publication::Pages;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet, VecDeque},
    path::Path,
    time::{Duration, Instant},
};

/// Internal page delivery; image leases survive cancellation and session promotion.
pub enum LiveEvent {
    Page {
        revision: u32,
        page: LivePage,
        visible: bool,
        changed: bool,
    },
    Frame {
        frame: PreviewFrame,
        pages: Vec<LivePage>,
        changed: Vec<usize>,
        trace: Vec<Value>,
        rasterized: Vec<usize>,
    },
    Cancelled(u32),
    Fault {
        revision: u32,
        message: String,
    },
}

#[derive(Default)]
struct Run {
    revision: u32,
    serial: u32,
    bootstrapping: bool,
    ended: bool,
    trace: Vec<Value>,
    rasterized: Vec<usize>,
    reused: BTreeSet<usize>,
    before: BTreeMap<usize, String>,
    raw: Vec<LivePage>,
}

pub struct Live {
    process: Option<Process>,
    project: Project,
    dpi: u16,
    visible: usize,
    desired: u32,
    run: Run,
    retiring: Vec<std::thread::JoinHandle<Result<(), TexError>>>,
    release_old: Option<std::sync::mpsc::Sender<()>>,
    received: i64,
    pending: VecDeque<(u32, i64, i64)>,
    out: VecDeque<LiveEvent>,
    pages: Pages,
    opened: BTreeSet<String>,
    auxiliary: Vec<String>,
    cursor: Option<(String, usize)>,
    log: Vec<String>,
    first_error: Option<usize>,
    retried: bool,
    last_progress: Instant,
}

impl Live {
    /// Open a private project mirror at the given rendering density.
    /// # Errors
    /// Returns a project IO or unsupported density error.
    pub fn new(root: &Path, dpi: u16) -> Result<Self, TexError> {
        Self::with_fonts(root, dpi, &[])
    }

    /// Open a mirror with project-scoped font settings, leaving source files untouched.
    /// # Errors
    /// Returns unsupported density or project I/O errors.
    pub fn with_fonts(root: &Path, dpi: u16, files: &[(String, String)]) -> Result<Self, TexError> {
        crate::check_density(dpi)?;
        let project = Project::new(root)?;
        crate::resources::font_files(files, root, project.dir.path())?;
        Ok(Self::from_project(project, dpi))
    }
    fn from_project(project: Project, dpi: u16) -> Self {
        Self {
            project,
            dpi,
            process: None,
            visible: 0,
            desired: 0,
            run: Run::default(),
            retiring: Vec::new(),
            release_old: None,
            received: 0,
            pending: VecDeque::new(),
            out: VecDeque::new(),
            pages: Pages::default(),
            opened: BTreeSet::new(),
            auxiliary: Vec::new(),
            cursor: None,
            log: Vec::new(),
            first_error: None,
            retried: false,
            last_progress: Instant::now(),
        }
    }

    /// A clone of the current page leases remains renderable after promotion or cancellation.
    #[must_use]
    pub fn published(&self) -> Vec<LivePage> {
        self.pages.shown.values().cloned().collect()
    }

    /// Stop the C group while retaining the latest inputs for a later rebuild.
    /// # Errors
    /// Returns an error if a retired process group failed to exit.
    pub fn stop(&mut self) -> Result<(), TexError> {
        self.process.take();
        self.pending.clear();
        self.out.clear();
        self.run.raw.clear();
        self.pages = Pages::default();
        self.release_old.take();
        self.reap(true)
    }

    /// Reopen the current mirror after a persistent idle failure.
    /// # Errors
    /// Rejects superseded revisions and failed child starts.
    pub fn restart(&mut self, revision: u32) -> Result<(), TexError> {
        if self.desired != revision {
            return Err(TexError::Cancelled);
        }
        self.retried = false;
        self.start()
    }

    /// Read the next progressive event. A failed child is rebuilt from the current mirror once.
    /// # Errors
    /// Returns a persistent engine failure after recovery.
    pub fn poll(&mut self, wait: Duration) -> Result<Option<LiveEvent>, TexError> {
        if let Some(event) = self.next_event() {
            return Ok(Some(event));
        }
        if self.process.is_none() && self.run.ended {
            return Ok(None);
        }
        let deadline = Instant::now() + wait;
        loop {
            match self.receive(deadline.saturating_duration_since(Instant::now())) {
                Ok(false) => return Ok(None),
                Ok(true) => {}
                Err(error) => self.recover(error)?,
            }
            if let Some(event) = self.next_event() {
                return Ok(Some(event));
            }
            if Instant::now() >= deadline {
                return Ok(None);
            }
        }
    }
    /// Poll one cancellation interval while the caller retains the session.
    /// # Errors
    /// Returns a persistent typesetting or process error.
    pub fn poll_until(
        &mut self,
        cancel: &CancelToken,
    ) -> Result<std::task::Poll<Option<LiveEvent>>, TexError> {
        use std::task::Poll;
        if cancel.check().is_err()
            || (self.process.is_none() && self.run.ended && self.out.is_empty())
        {
            return Ok(Poll::Ready(None));
        }
        Ok(self
            .poll(Duration::from_millis(1))?
            .map_or(Poll::Pending, |event| Poll::Ready(Some(event))))
    }
    fn next_event(&mut self) -> Option<LiveEvent> {
        let event = self.out.pop_front()?;
        if matches!(event, LiveEvent::Page { visible: true, .. }) {
            self.release_old.take();
        }
        Some(event)
    }
    fn recover(&mut self, error: TexError) -> Result<(), TexError> {
        self.process.take();
        if self.retried {
            return Err(error);
        }
        self.retried = true;
        self.out.push_back(LiveEvent::Fault {
            revision: self.desired,
            message: error.to_string(),
        });
        if self.pages.sealed && self.run.revision == self.desired {
            self.end_frame(0)
        } else {
            self.start()
        }
    }

    /// Wait for this revision, delivering ready pages as soon as they are readable.
    /// # Errors
    /// Returns cancellation or unrecoverable engine errors.
    pub fn finish(
        &mut self,
        cancel: &CancelToken,
        publish: &mut dyn FnMut(&LiveEvent),
    ) -> Result<PreviewFrame, TexError> {
        loop {
            if cancel.check().is_err() {
                #[cfg(windows)]
                self.process.take();
                #[cfg(unix)]
                if let Some(child) = &mut self.process {
                    child.suspend();
                }
                return Err(TexError::Cancelled);
            }
            if let Some(event) = self.poll(Duration::from_millis(2))? {
                publish(&event);
                if let LiveEvent::Frame { frame, .. } = event
                    && frame.revision == self.desired
                {
                    return Ok(frame);
                }
            }
        }
    }
}

impl PreviewEngine for Live {
    fn update(
        &mut self,
        changes: &[FileChange],
        cancel: &CancelToken,
    ) -> Result<PreviewFrame, TexError> {
        cancel.check()?;
        self.submit(self.desired + 1, changes, &[], self.visible)?;
        self.finish(cancel, &mut |_| {})
    }
    fn update_progressive(
        &mut self,
        request: &crate::engine::Update<'_>,
        cancel: &CancelToken,
        on_page: &mut dyn FnMut(u32, &crate::engine::PageRef),
    ) -> Result<PreviewFrame, TexError> {
        cancel.check()?;
        self.submit(
            request.revision,
            request.changes,
            request.external,
            request.visible_page,
        )?;
        self.finish(cancel, &mut |e| {
            if let LiveEvent::Page { revision, page, .. } = e {
                on_page(*revision, &page.page);
            }
        })
    }
    fn render_page(&self, hash: &str, scale: f64) -> Result<Vec<u8>, TexError> {
        self.pages
            .shown
            .values()
            .find(|p| p.page.hash == hash)
            .ok_or(TexError::PageUnavailable)?
            .png(scale)
    }
}

#[cfg(test)]
mod tests;
