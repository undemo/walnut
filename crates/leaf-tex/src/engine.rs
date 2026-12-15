use crate::{CancelToken, TexError, format, pages};
use leaf_core::{Diagnostic, FileChange};
pub use pages::PageRef;
use serde::Serialize;
use std::{
    collections::{HashMap, HashSet},
    fs,
    path::{Path, PathBuf},
};
use tempfile::TempDir;

#[derive(Clone, Serialize)]
pub struct PreviewFrame {
    pub revision: u32,
    pub pages: Vec<PageRef>,
    pub diagnostics: Vec<Diagnostic>,
}

/// Project and document revisions are separate. One request applies an atomic project edit.
pub struct Update<'a> {
    pub revision: u32,
    pub changes: &'a [FileChange],
    pub external: &'a [String],
    pub visible_page: usize,
}

/// Compile workspace source and render immutable page references.
pub trait PreviewEngine: Send {
    /// # Errors
    /// Returns cancellation, file or renderer failures.
    fn update(
        &mut self,
        changes: &[FileChange],
        cancel: &CancelToken,
    ) -> Result<PreviewFrame, TexError>;
    /// Deliver a progressive revision. Full builds publish only their final frame.
    /// # Errors
    /// Returns cancellation, file or renderer failures.
    fn update_progressive(
        &mut self,
        request: &Update<'_>,
        cancel: &CancelToken,
        _on_page: &mut dyn FnMut(u32, &PageRef),
    ) -> Result<PreviewFrame, TexError> {
        let mut frame = self.update(request.changes, cancel)?;
        frame.revision = request.revision;
        Ok(frame)
    }

    /// # Errors
    /// Returns an error for unknown hashes, invalid scale or renderer failures.
    fn render_page(&self, hash: &str, scale: f64) -> Result<Vec<u8>, TexError>;
}

pub struct FullBuild {
    pub(super) root: PathBuf,
    pub font_files: Vec<(String, String)>,
    pub(super) frame: PreviewFrame,
    dpi: u16,
    vector_keys: HashMap<String, String>,
    images: TempDir,
}

impl FullBuild {
    /// # Errors
    /// Requires a readable project and writable temporary directory.
    pub fn new(root: &Path) -> Result<Self, TexError> {
        Self::at_density(root, 72)
    }

    /// Open a full build whose page keys describe native pixels at the chosen density.
    /// # Errors
    /// Returns an error for unsupported densities or inaccessible paths.
    pub fn at_density(root: &Path, dpi: u16) -> Result<Self, TexError> {
        crate::check_density(dpi)?;
        Ok(Self {
            root: root.canonicalize()?,
            font_files: vec![],
            images: tempfile::tempdir()?,
            dpi,
            vector_keys: HashMap::new(),
            frame: PreviewFrame {
                revision: 0,
                pages: vec![],
                diagnostics: vec![],
            },
        })
    }

    fn prune_images(&self, pages: &[PageRef]) -> Result<(), TexError> {
        let hashes: HashSet<_> = pages.iter().map(|page| page.hash.as_str()).collect();
        for entry in fs::read_dir(self.images.path())? {
            let entry = entry?;
            let name = entry.file_name();
            if let Some(hash) = name.to_str()
                && !hashes.contains(hash)
            {
                fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }

    pub(super) fn compile_pdf(
        &self,
        locations: bool,
        cancel: &CancelToken,
    ) -> Result<(TempDir, String, Vec<String>), TexError> {
        let build = tempfile::tempdir()?;
        crate::resources::font_files(&self.font_files, &self.root, build.path())?;
        let source = fs::read_to_string(self.root.join("main.tex"))?;
        let (log, inputs) = format::compile(&source, &self.root, build.path(), locations, cancel)?;
        Ok((build, log, inputs))
    }

    pub(super) fn inspect_pdf(
        &mut self,
        build: &Path,
        cancel: &CancelToken,
    ) -> Result<(), TexError> {
        let (pages, keys) = pages::inspect(
            build,
            self.images.path(),
            &self.vector_keys,
            self.dpi,
            cancel,
        )?;
        cancel.check()?;
        self.prune_images(&pages)?;
        self.vector_keys = keys;
        self.frame.pages = pages;
        Ok(())
    }
}

impl PreviewEngine for FullBuild {
    /// Compile the workspace after the caller flushes it to disk. `FullBuild` ignores
    /// the incremental changes supplied to preview engines.
    fn update(
        &mut self,
        _changes: &[FileChange],
        cancel: &CancelToken,
    ) -> Result<PreviewFrame, TexError> {
        Ok(self.converge(self.frame.revision + 1, true, cancel)?.frame)
    }

    fn render_page(&self, hash: &str, scale: f64) -> Result<Vec<u8>, TexError> {
        let page = self
            .frame
            .pages
            .iter()
            .find(|page| page.hash == hash)
            .ok_or(TexError::PageUnavailable)?;
        crate::raster::png(&self.images.path().join(hash), page, self.dpi, scale)
    }
}

#[cfg(test)]
mod tests;
