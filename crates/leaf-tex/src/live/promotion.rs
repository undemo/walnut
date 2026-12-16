use super::{Live, LiveEvent};
use crate::{CancelToken, TexError, engine::PreviewFrame};
#[cfg(unix)]
use rustix::process::{Pid, setpriority_pgrp, test_kill_process_group};
use std::{
    path::Path,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};

/// A private, cancellable convergence build for one exact project revision.
pub struct Candidate {
    pub(super) session: Live,
    pub(super) ready: bool,
}

impl Live {
    /// Capture the input revision and its converged aux/bbl files for a new session.
    /// # Errors
    /// Rejects stale revisions or invalid auxiliary paths.
    pub fn candidate(
        &self,
        revision: u32,
        aux: &[(String, Vec<u8>)],
    ) -> Result<Candidate, TexError> {
        self.candidate_at(revision, self.dpi, Some(aux))
    }

    /// Snapshot a revision at the requested output density, optionally replacing auxiliary files.
    /// # Errors
    /// Returns cancellation for superseded revisions or invalid inputs.
    pub fn candidate_at(
        &self,
        revision: u32,
        dpi: u16,
        aux: Option<&[(String, Vec<u8>)]>,
    ) -> Result<Candidate, TexError> {
        crate::check_density(dpi)?;
        if revision != self.desired || revision == 0 {
            return Err(TexError::Cancelled);
        }
        let mirror = self.project.fork()?;
        if aux.is_some() {
            for path in &self.auxiliary {
                std::fs::remove_file(mirror.dir.path().join(path))?;
            }
        }
        for (path, data) in aux.unwrap_or_default() {
            if !matches!(
                Path::new(path).extension().and_then(|s| s.to_str()),
                Some("aux" | "bbl" | "toc" | "lof" | "lot" | "out")
            ) {
                return Err(TexError::Live("invalid auxiliary file".into()));
            }
            mirror.write(path, data)?;
        }
        let mut session = Self::from_project(mirror, dpi);
        session.auxiliary = aux.map_or_else(
            || self.auxiliary.clone(),
            |a| a.iter().map(|(path, _)| path.clone()).collect(),
        );
        session.cursor.clone_from(&self.cursor);
        session.visible = self.visible;
        session.desired = revision;
        Ok(Candidate {
            session,
            ready: false,
        })
    }

    /// Promote only a complete, successful candidate for the still-current revision.
    /// The session owns old process groups until their cleanup workers exit.
    /// # Errors
    /// Returns cancellation for stale results or errors for incomplete candidates.
    pub fn promote(&mut self, candidate: Candidate) -> Result<(), TexError> {
        if self.desired != candidate.session.desired {
            return Err(TexError::Cancelled);
        }
        if !candidate.ready || (self.run.revision == self.desired && self.pages.sealed) {
            return Err(TexError::Live(
                "cannot promote incomplete or erroneous revision".into(),
            ));
        }
        self.reap(false)?;
        let mut retired = std::mem::replace(self, candidate.session);
        self.retiring = std::mem::take(&mut retired.retiring);
        #[cfg(unix)]
        let group = retired
            .process
            .as_ref()
            .and_then(|p| i32::try_from(p.pid()).ok())
            .and_then(Pid::from_raw);
        let (release, wait) = mpsc::channel();
        self.release_old = Some(release);
        let deadline = Instant::now() + Duration::from_millis(32);
        self.retiring.push(thread::spawn(move || {
            let _ = wait.recv_timeout(deadline.saturating_duration_since(Instant::now()));
            // Reaping dozens of page tables competes with the next input on two cores.
            #[cfg(unix)]
            if let Some(pid) = group {
                let _ = setpriority_pgrp(Some(pid), 19);
            }
            drop(retired);
            #[cfg(unix)]
            return wait_for_exit(group);
            #[cfg(windows)]
            Ok(())
        }));
        Ok(())
    }

    pub(super) fn reap(&mut self, wait: bool) -> Result<(), TexError> {
        let mut result = Ok(());
        for worker in self.retiring.extract_if(.., |w| wait || w.is_finished()) {
            let joined = worker
                .join()
                .unwrap_or_else(|_| Err(TexError::Live("retirement worker exited".into())));
            result = result.and(joined);
        }
        result
    }
}
impl Candidate {
    /// Typeset all pages privately. The caller publishes the frame after promotion.
    /// # Errors
    /// Returns cancellation or a process failure.
    pub fn compile(&mut self, cancel: &CancelToken) -> Result<PreviewFrame, TexError> {
        cancel.check()?;
        self.ready = false;
        self.session.start()?;
        let result = self.session.finish(cancel, &mut |_: &LiveEvent| {});
        if result.is_err() {
            self.session.process.take();
        }
        if let Ok(f) = &result {
            self.ready = !f.diagnostics.iter().any(|d| d.severity == "error");
        }
        result
    }
}

#[cfg(unix)]
fn wait_for_exit(group: Option<Pid>) -> Result<(), TexError> {
    let Some(group) = group else {
        return Ok(());
    };
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        match test_kill_process_group(group) {
            Err(rustix::io::Errno::SRCH) => return Ok(()),
            // Darwin can report EPERM while a group contains only exiting workers.
            #[cfg(target_os = "macos")]
            Err(rustix::io::Errno::PERM) if Instant::now() < deadline => {}
            Err(e) => return Err(std::io::Error::from(e).into()),
            Ok(()) if Instant::now() >= deadline => {
                return Err(TexError::Live("retired process group still exists".into()));
            }
            Ok(()) => {}
        }
        thread::sleep(Duration::from_millis(1));
    }
}

impl Candidate {
    /// Lease the private page images for publication once this candidate is promoted.
    #[must_use]
    pub fn published(&self) -> Vec<super::LivePage> {
        self.session.published()
    }
}

impl Drop for Live {
    fn drop(&mut self) {
        self.release_old.take();
        let _ = self.reap(true);
    }
}
