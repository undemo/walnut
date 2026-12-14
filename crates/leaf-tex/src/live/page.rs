//! Content-addressed captures stay readable while a frame or HTTP reader owns them.
use crate::{TexError, engine::PageRef};
use std::{
    path::{Path, PathBuf},
    sync::Arc,
};
use tempfile::TempPath;

#[derive(Clone)]
pub struct LivePage {
    pub page: PageRef,
    pixels: Arc<TempPath>,
    dpi: u16,
}

impl LivePage {
    pub(super) fn capture(
        index: usize,
        key: &str,
        dpi: u16,
        source: PathBuf,
    ) -> Result<Self, TexError> {
        let (dimensions, hash) = key
            .split_once('-')
            .ok_or_else(|| TexError::Live("missing pixel dimensions".into()))?;
        let (w, h) = dimensions
            .split_once('x')
            .ok_or_else(|| TexError::Live("invalid pixel dimensions".into()))?;
        let scale = 72.0 / f64::from(dpi);
        let dimension = |s: &str| {
            s.parse::<u32>()
                .map(|n| f64::from(n) * scale)
                .map_err(|_| TexError::Live("invalid page size".into()))
        };
        // Moving the file outside the revision directory lets subsequent revisions and
        // process restarts reclaim their whole directory without invalidating readers.
        let suffix = source.extension().and_then(|s| s.to_str()).unwrap_or("qoi");
        let dst = tempfile::Builder::new()
            .prefix("leaf-page-")
            .suffix(&format!(".{suffix}"))
            .tempfile_in(super::process::temp_root())?
            .into_temp_path();
        std::fs::rename(source, &dst)?;
        Ok(Self {
            page: PageRef {
                index,
                width: dimension(w)?,
                height: dimension(h)?,
                hash: hash.into(),
            },
            pixels: Arc::new(dst),
            dpi,
        })
    }

    /// Path to the ready RGB or QOI capture, valid for the lifetime of this page.
    #[must_use]
    pub fn image(&self) -> &Path {
        self.pixels.as_ref().as_ref()
    }

    /// Encode the page at the requested display size.
    /// # Errors
    /// Returns an error for invalid scale or unreadable captures.
    pub fn png(&self, scale: f64) -> Result<Vec<u8>, TexError> {
        crate::raster::png(self.image(), &self.page, self.dpi, scale)
    }
}
