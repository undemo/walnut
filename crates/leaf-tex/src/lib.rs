//! Incremental and full document compilation with content-addressed page rendering.
mod command;
pub mod convergence;
mod diagnostics;
pub mod engine;
pub mod figure;
mod format;
pub mod live;
pub mod location;
mod pages;
mod raster;
mod resources;

use std::sync::atomic::{AtomicBool, Ordering};
#[derive(Default)]
pub struct CancelToken(AtomicBool);
impl CancelToken {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Release);
    }
    /// # Errors
    /// Returns `TexError::Cancelled` after cancellation.
    pub fn check(&self) -> Result<(), TexError> {
        if self.0.load(Ordering::Acquire) {
            Err(TexError::Cancelled)
        } else {
            Ok(())
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum TexError {
    #[error("Live2: {0}")]
    Live(String),
    #[error("Live2 protocol: {0}")]
    Protocol(#[from] serde_json::Error),
    #[error("build superseded")]
    Cancelled,
    #[error("unknown page")]
    PageUnavailable,
    #[error("invalid scale")]
    InvalidScale,
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error("{0}")]
    Compiler(String),
    #[error("{0}")]
    Render(String),
}

pub(crate) fn check_density(dpi: u16) -> Result<(), TexError> {
    if matches!(dpi, 72 | 144 | 216) {
        Ok(())
    } else {
        Err(TexError::InvalidScale)
    }
}
