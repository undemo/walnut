//! Requests own their output directory, so parsing and PDF conversion can run off the Live actor.
use super::{Candidate, Live, replies::Ticket};
use crate::{
    CancelToken, TexError,
    location::{LocatedPdf, LocationError},
};
use leaf_synctex::Index;
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    sync::Arc,
    time::{Duration, Instant},
};
use tempfile::TempDir;

pub type PublishedIndex = (Index, BTreeMap<usize, String>);

pub struct LocationRequest {
    reply: Ticket,
    dir: TempDir,
    project: Arc<TempDir>,
    _export: Arc<TempDir>,
    resources: Arc<crate::resources::Resources>,
    page: Option<usize>,
    published: BTreeMap<usize, (String, bool)>,
}

impl LocationRequest {
    /// Read the exact closed prefix returned by the engine.
    /// # Errors
    /// Reports cancellation, IO or invalid records. The hashes identify the exact displayed captures.
    pub fn verified_index(
        self,
        paths: &BTreeSet<String>,
        cancel: &CancelToken,
        deadline: Instant,
        source: Option<(&str, BTreeSet<usize>)>,
    ) -> Result<Option<PublishedIndex>, LocationError> {
        cancel.check()?;
        let Some(retained) = self.reply.wait(deadline) else {
            return Ok(None);
        };
        cancel.check()?;
        let hashes = self
            .published
            .into_iter()
            .filter(|(p, (_, fresh))| *fresh || *p <= retained)
            .map(|(p, (hash, _))| (p, hash))
            .collect();
        let bytes = fs::read(self.dir.path().join("layout.synctex"))?;
        let root = self.project.path();
        let index = if let Some((path, lines)) = source {
            Index::read_lines(&bytes, root, path, &lines)?
        } else {
            Index::read_plain(&bytes, root, paths, self.page)?
        };
        Ok(Some((index, hashes)))
    }
}

pub struct FrozenLocation {
    request: LocationRequest,
    sizes: Vec<(f64, f64)>,
}
impl FrozenLocation {
    /// Convert the same-revision XDV in the leased project resource directory.
    /// # Errors
    /// Reports cancellation, failed conversion and invalid map data.
    pub fn prepare(
        self,
        paths: &BTreeSet<String>,
        cancel: &CancelToken,
    ) -> Result<Option<LocatedPdf>, LocationError> {
        cancel.check()?;
        if self
            .request
            .reply
            .wait(Instant::now() + Duration::from_millis(250))
            .is_none()
        {
            return Ok(None);
        }
        cancel.check()?;
        Ok(Some(LocatedPdf::from_xdv(
            self.request.dir.path(),
            self.request.project.path(),
            &self.sizes,
            &self.request.resources,
            paths,
            cancel,
        )?))
    }
}

impl Live {
    fn location(
        &self,
        revision: u32,
        page: i64,
        retained: bool,
    ) -> Result<Option<LocationRequest>, TexError> {
        let Some(child) = &self.process else {
            return Ok(None);
        };
        if self.desired != revision || self.run.revision != revision || self.pages.sealed {
            return Ok(None);
        }
        self.request_map(child, page, retained).map(Some)
    }
    fn request_map(
        &self,
        child: &super::Process,
        page: i64,
        retained: bool,
    ) -> Result<LocationRequest, TexError> {
        let dir = tempfile::Builder::new()
            .prefix("location-")
            .tempdir_in(child.output.path())?;
        let token = dir
            .path()
            .file_name()
            .and_then(|v| v.to_str())
            .ok_or(TexError::PageUnavailable)?;
        let tag = if retained {
            "leaf-prefix"
        } else {
            "leaf-location"
        };
        let reply = child.replies.register(token)?;
        let minimum = if page == 0 { self.last_rendered() } else { 0 };
        child.request(&json!([tag, self.run.serial, page, token, minimum]))?;
        Ok(LocationRequest {
            reply,
            dir,
            project: Arc::clone(&self.project.dir),
            _export: Arc::clone(&child.output),
            resources: Arc::clone(&child.resources),
            page: usize::try_from(page).ok().filter(|p| *p > 0),
            published: self
                .pages
                .shown
                .iter()
                .map(|(i, p)| (*i, (p.page.hash.clone(), self.fresh(*i))))
                .collect(),
        })
    }
    fn last_rendered(&self) -> usize {
        if self.run.ended {
            return self.pages.shown.keys().next_back().copied().unwrap_or(0);
        }
        self.run
            .raw
            .iter()
            .map(|p| p.page.index)
            .chain(self.run.rasterized.iter().chain(&self.run.reused).copied())
            .max()
            .unwrap_or(0)
    }
    fn fresh(&self, page: usize) -> bool {
        self.run.ended
            || self.run.rasterized.contains(&page)
            || self.run.reused.contains(&page)
            || self.run.raw.iter().any(|p| p.page.index == page)
    }
    /// Request closed records for a displayed page, or the currently published prefix for forward lookup.
    /// # Errors
    /// Returns errors creating the request or writing to the engine.
    pub fn location_map(
        &self,
        revision: u32,
        page: Option<(usize, &str)>,
        retained: bool,
    ) -> Result<Option<LocationRequest>, TexError> {
        let number = if let Some((page, hash)) = page {
            if self
                .pages
                .shown
                .get(&page)
                .is_none_or(|p| p.page.hash != hash)
            {
                return Ok(None);
            }
            i64::try_from(page).map_err(|_| TexError::PageUnavailable)?
        } else {
            0
        };
        self.location(
            revision,
            number,
            retained || page.is_some_and(|(i, _)| !self.fresh(i)),
        )
    }
}
impl Candidate {
    /// Queue a capture while the completed candidate still owns its typesetter.
    /// # Errors
    /// Reports failure to send the read request.
    pub fn freeze_location(&self) -> Result<Option<FrozenLocation>, TexError> {
        if !self.ready {
            return Ok(None);
        }
        let sizes = self
            .session
            .pages
            .shown
            .values()
            .map(|p| (p.page.width, p.page.height))
            .collect();
        Ok(self
            .session
            .location(self.session.desired, -1, false)?
            .map(|request| FrozenLocation { request, sizes }))
    }
}
