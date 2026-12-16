use super::{
    Live, LiveEvent, Run,
    batch::{Batch, open_command, paragraph},
    process::{Process, now},
};
use crate::TexError;
use leaf_core::FileChange;
use serde_json::{Value, json};
use std::time::Instant;

impl Live {
    /// Submit a revision. Multiple text or binary changes become visible atomically.
    /// External paths are read from the originating workspace, including deletions.
    /// # Errors
    /// Rejects stale revisions, invalid edits and unreadable dependencies.
    pub fn submit(
        &mut self,
        revision: u32,
        changes: &[FileChange],
        external: &[String],
        visible: usize,
    ) -> Result<(), TexError> {
        self.submit_inputs(revision, changes, &[], external, visible)
    }

    /// Apply the latest full text of changed editor documents alongside external file changes.
    /// # Errors
    /// Returns errors for stale revisions, invalid paths or engine failure.
    pub fn submit_inputs(
        &mut self,
        revision: u32,
        changes: &[FileChange],
        texts: &[(String, String)],
        external: &[String],
        visible: usize,
    ) -> Result<(), TexError> {
        self.check_revision(revision)?;
        let mut batch = Batch::default();
        let mut unsupported = Vec::new();
        for path in external {
            if changes.iter().any(|edit| &edit.path == path) || texts.iter().any(|(p, _)| p == path)
            {
                continue;
            }
            if let Some(text) = self.project.saved_text(path)? {
                batch.external(&self.project, &self.opened, path, text, visible)?;
            } else {
                unsupported.push(path);
            }
        }
        for (path, text) in texts {
            batch.external(&self.project, &self.opened, path, text.clone(), visible)?;
        }
        for edit in changes {
            batch.edit(&self.project, &self.opened, edit, visible, None)?;
        }
        if !unsupported.is_empty() {
            let mirror = self.project.fork()?;
            for path in unsupported {
                mirror.refresh(path)?;
            }
            self.process.take();
            self.project = mirror;
        }
        self.apply_batch(revision, visible, batch)
    }

    /// Open or replace a source, including a new file in the project mirror.
    /// # Errors
    /// Returns project or engine errors.
    pub fn set_source(
        &mut self,
        revision: u32,
        path: &str,
        text: &str,
        visible: usize,
        cursor: Option<usize>,
    ) -> Result<(), TexError> {
        self.check_revision(revision)?;
        let fence = cursor.map(|offset| paragraph(text, offset)).transpose()?;
        self.project.write(path, text.as_bytes())?;
        self.project.edits.remove(path);
        self.begin(revision, visible);
        self.cursor = fence.map(|offset| (path.into(), offset));
        self.opened.insert(path.into());
        self.command(&open_command(path, text, visible, fence))
    }
    /// Apply one edit, optionally placing the next checkpoint near an explicit UTF-8 cursor.
    /// # Errors
    /// Rejects stale revisions, invalid ranges and cursor positions.
    pub fn submit_edit(
        &mut self,
        revision: u32,
        change: &FileChange,
        visible: usize,
        cursor: Option<usize>,
    ) -> Result<(), TexError> {
        self.check_revision(revision)?;
        let mut batch = Batch::default();
        batch.edit(&self.project, &self.opened, change, visible, cursor)?;
        self.apply_batch(revision, visible, batch)
    }

    fn apply_batch(&mut self, revision: u32, visible: usize, batch: Batch) -> Result<(), TexError> {
        self.begin(revision, visible);
        self.opened.extend(batch.texts.keys().cloned());
        self.project.edits.extend(batch.texts);
        if let Some(cursor) = batch.cursor {
            self.cursor = Some(cursor);
        }
        if batch.commands.is_empty() && self.process.is_some() {
            return self.retag(revision);
        }
        if self.process.is_none() {
            return self.start();
        }
        let last = batch.commands.len() - 1;
        for (i, cmd) in batch.commands.iter().enumerate() {
            // Only the final acknowledgement may publish this project revision.
            if let Err(error) = self.send(cmd, if i == last { revision } else { 0 }) {
                return self.recover(error);
            }
        }
        Ok(())
    }

    fn retag(&mut self, revision: u32) -> Result<(), TexError> {
        if let Some(last) = self.pending.back_mut() {
            last.0 = revision;
            return Ok(());
        }
        self.run.revision = revision;
        if self.run.ended {
            self.end_frame(self.pages.current.len())?;
        }
        Ok(())
    }

    /// Rebuild the same edited project at the requested native pixel density.
    /// # Errors
    /// Rejects stale revisions, unsupported densities and engine failures.
    pub fn change_density(
        &mut self,
        revision: u32,
        dpi: u16,
        visible: usize,
    ) -> Result<(), TexError> {
        self.check_revision(revision)?;
        crate::check_density(dpi)?;
        self.begin(revision, visible);
        self.dpi = dpi;
        self.start()
    }
    fn check_revision(&mut self, r: u32) -> Result<(), TexError> {
        if r <= self.desired {
            Err(TexError::Live("stale project revision".into()))
        } else {
            self.received = now();
            Ok(())
        }
    }
    fn begin(&mut self, revision: u32, visible: usize) {
        self.out
            .retain(|event| matches!(event, LiveEvent::Cancelled(_)));
        if self.desired != 0 && (!self.run.ended || self.run.revision != self.desired) {
            self.out.push_back(LiveEvent::Cancelled(self.desired));
        }
        self.desired = revision;
        self.visible = visible;
        self.retried = false;
        self.last_progress = Instant::now();
    }
    fn command(&mut self, cmd: &Value) -> Result<(), TexError> {
        if self.process.is_none() {
            return self.start();
        }
        if let Err(error) = self.send(cmd, self.desired) {
            return self.recover(error);
        }
        Ok(())
    }
    fn send(&mut self, cmd: &Value, revision: u32) -> Result<(), TexError> {
        let stamp = now();
        let child = self
            .process
            .as_mut()
            .ok_or_else(|| TexError::Live("child unavailable".into()))?;
        child.send(cmd)?;
        self.pending.push_back((revision, self.received, stamp));
        Ok(())
    }
    pub(super) fn start(&mut self) -> Result<(), TexError> {
        self.process.take();
        self.project.flush()?;
        self.opened.clear();
        self.log.clear();
        self.first_error = None;
        self.pending.clear();
        self.pages.current.clear();
        self.reset_run(self.desired, 1, now());
        // XeTeX builds the format before opening its event channel on a fresh installation.
        self.run.bootstrapping = cfg!(any(windows, target_os = "linux"))
            && std::env::var_os("XDG_CACHE_HOME").is_some_and(|cache| {
                !std::path::Path::new(&cache)
                    .join("texpresso/format/texlive-xelatex.ini.fmt")
                    .is_file()
            });
        let cursor = self.cursor.as_ref().map(|(p, n)| (p.as_str(), *n));
        self.process = Some(Process::start(
            self.project.dir.path(),
            self.dpi,
            self.visible,
            cursor,
        )?);
        self.last_progress = Instant::now();
        Ok(())
    }
    pub(super) fn reset_run(&mut self, revision: u32, serial: u32, stamp: i64) {
        self.run = Run {
            revision,
            serial,
            before: self
                .pages
                .shown
                .iter()
                .map(|(i, p)| (*i, p.page.hash.clone()))
                .collect(),
            trace: vec![json!(["received", stamp])],
            ..Run::default()
        };
        self.pages.sealed = false;
    }
}
