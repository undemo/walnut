//! Asynchronous native interfaces for the Node service.
#![allow(clippy::missing_errors_doc, clippy::needless_pass_by_value)]
mod build;
mod documents;
mod history;
mod live;
mod location;
mod packet;
mod versions;
mod word;
pub use history::ignore_update;
use leaf_core::text::Utf16Index;
use leaf_tex::{CancelToken, TexError};
pub use location::crop_snapshot;
use napi::{Error, Result, Status};
use napi_derive::napi;
use notify::{RecommendedWatcher, RecursiveMode, Watcher};
use std::{
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};
pub use word::export_word;

fn failure(error: impl std::fmt::Display) -> Error {
    Error::from_reason(error.to_string())
}

fn engine_error(error: TexError) -> Error {
    let status = match error {
        TexError::Cancelled => Status::Cancelled,
        TexError::PageUnavailable | TexError::InvalidScale => Status::InvalidArg,
        _ => Status::GenericFailure,
    };
    Error::new(status, error.to_string())
}

/// Cancel an in-flight compiler process, including native thread-pool work.
#[napi]
#[derive(Default)]
pub struct Cancellation {
    inner: Arc<CancelToken>,
}
#[napi]
impl Cancellation {
    #[napi(constructor)]
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }
    #[napi]
    pub fn cancel(&self) {
        self.inner.cancel();
    }
}

#[napi]
pub fn byte_offset(text: String, units: u32) -> Result<u32> {
    let byte = Utf16Index::new(&text)
        .byte(units as usize)
        .map_err(|e| Error::new(Status::InvalidArg, e.to_string()))?;
    u32::try_from(byte).map_err(failure)
}
#[napi]
pub fn utf16_offset(text: String, byte: u32) -> Result<u32> {
    let units = Utf16Index::new(&text)
        .units(byte as usize)
        .map_err(|e| Error::new(Status::InvalidArg, e.to_string()))?;
    u32::try_from(units).map_err(failure)
}

/// Coalesce filesystem events until the workspace consumes them.
#[napi]
pub struct ProjectWatcher {
    _watcher: RecommendedWatcher,
    dirty: Arc<AtomicBool>,
}
#[napi]
impl ProjectWatcher {
    #[napi(constructor)]
    pub fn new(root: String) -> Result<Self> {
        let dirty = Arc::new(AtomicBool::new(false));
        let flag = dirty.clone();
        let mut watcher = notify::recommended_watcher(move |_: notify::Result<notify::Event>| {
            flag.store(true, Ordering::Release);
        })
        .map_err(failure)?;
        watcher
            .watch(Path::new(&root), RecursiveMode::Recursive)
            .map_err(failure)?;
        Ok(Self {
            _watcher: watcher,
            dirty,
        })
    }
    #[napi]
    #[must_use]
    pub fn changed(&self) -> bool {
        self.dirty.swap(false, Ordering::AcqRel)
    }
}

async fn blocking<T: Send + 'static>(
    job: impl FnOnce() -> Result<T> + Send + 'static,
) -> Result<T> {
    napi::tokio::task::spawn_blocking(job)
        .await
        .map_err(failure)?
}
