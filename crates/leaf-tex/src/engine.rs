use crate::{CancelToken, TexError, diagnostics, format, pages};
use leaf_core::{Diagnostic, FileChange};
pub use pages::PageRef;
use serde::Serialize;
use std::{
    collections::HashSet,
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

/// Compile workspace source and render immutable page references.
pub trait PreviewEngine: Send {
    /// # Errors
    /// Returns cancellation, file or renderer failures.
    fn update(
        &mut self,
        changes: &[FileChange],
        cancel: &CancelToken,
    ) -> Result<PreviewFrame, TexError>;
    /// # Errors
    /// Returns an error for unknown hashes, invalid scale or renderer failures.
    fn render_page(&self, hash: &str, scale: f64) -> Result<Vec<u8>, TexError>;
}

pub struct FullBuild {
    root: PathBuf,
    frame: PreviewFrame,
    pdf: Option<TempDir>,
    images: TempDir,
}

impl FullBuild {
    /// # Errors
    /// Requires a readable project and writable temporary directory.
    pub fn new(root: &Path) -> Result<Self, TexError> {
        Ok(Self {
            root: root.canonicalize()?,
            images: tempfile::tempdir()?,
            pdf: None,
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
            if let Some((hash, _)) = name.to_str().and_then(|name| name.split_once('-'))
                && !hashes.contains(hash)
            {
                fs::remove_file(entry.path())?;
            }
        }
        Ok(())
    }

    fn build(&mut self, cancel: &CancelToken) -> Result<(), TexError> {
        let build = tempfile::tempdir()?;
        let source = fs::read_to_string(self.root.join("main.tex"))?;
        let log = format::compile(&source, &self.root, build.path(), cancel)?;
        let pages = pages::inspect(build.path(), cancel)?;
        cancel.check()?;
        self.prune_images(&pages)?;
        self.pdf = Some(build);
        self.frame.pages = pages;
        self.frame.diagnostics = diagnostics::parse(&log, &self.root);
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
        match self.build(cancel) {
            Err(TexError::Compiler(log)) => {
                self.frame.diagnostics = diagnostics::parse(&log, &self.root);
                if self.frame.diagnostics.is_empty() {
                    self.frame.diagnostics.push(Diagnostic {
                        severity: "error",
                        path: "main.tex".into(),
                        line: 1,
                        message: log.trim().into(),
                        raw: log,
                    });
                }
            }
            result => result?,
        }
        self.frame.revision += 1;
        Ok(self.frame.clone())
    }

    fn render_page(&self, hash: &str, scale: f64) -> Result<Vec<u8>, TexError> {
        let page = self
            .frame
            .pages
            .iter()
            .find(|page| page.hash == hash)
            .ok_or(TexError::PageUnavailable)?;
        let build = self.pdf.as_ref().ok_or(TexError::PageUnavailable)?;
        // Bound the working pixmap before handing its dimensions to MuPDF.
        if !scale.is_finite()
            || scale <= 0.0
            || page.width * page.height * scale * scale > 32_000_000.0
        {
            return Err(TexError::InvalidScale);
        }
        // Keep the three browser density tiers on disk; other requested scales are one-off.
        if !matches!(scale, 1.0 | 2.0 | 3.0) {
            return pages::render(build.path(), page.index, scale);
        }
        let file = self.images.path().join(format!("{hash}-{scale}.png"));
        if !file.exists() {
            fs::write(&file, pages::render(build.path(), page.index, scale)?)?;
        }
        Ok(fs::read(file)?)
    }
}

#[cfg(test)]
mod tests;
