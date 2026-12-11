//! Full document compilation and content-addressed page rendering.
mod command;
mod diagnostics;
pub mod engine;
mod format;
mod pages;

use std::sync::atomic::{AtomicBool, Ordering};
#[derive(Default)]
pub struct CancelToken(AtomicBool);
impl CancelToken {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Release);
    }
    pub(crate) fn check(&self) -> Result<(), TexError> {
        if self.0.load(Ordering::Acquire) {
            Err(TexError::Cancelled)
        } else {
            Ok(())
        }
    }
}

#[derive(Debug, thiserror::Error)]
pub enum TexError {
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
