//! Host services shared by the parser and the writer during one synchronous conversion.
use std::{
    cell::RefCell,
    path::{Path, PathBuf},
};

pub enum Figure<'a> {
    Tex(&'a str),
    Pdf(&'a str),
}

pub struct Project {
    pub root: PathBuf,
    pub render: Box<dyn Fn(Figure<'_>, u32) -> Option<Vec<u8>>>,
    pub cancelled: Box<dyn Fn() -> bool>,
}

thread_local! {
    static CURRENT: RefCell<Option<Project>> = const { RefCell::new(None) };
}

impl Project {
    /// A worker thread may serve another project after a failure or panic.
    pub fn run<T>(self, convert: impl FnOnce() -> T) -> T {
        struct Restore(Option<Project>);
        impl Drop for Restore {
            fn drop(&mut self) {
                CURRENT.set(self.0.take());
            }
        }
        let _restore = Restore(CURRENT.replace(Some(self)));
        convert()
    }
}

pub fn current<T>(f: impl FnOnce(&Project) -> T) -> Option<T> {
    CURRENT.with_borrow(|p| p.as_ref().map(f))
}

pub fn cancelled() -> bool {
    current(|p| (p.cancelled)()).unwrap_or(false)
}

pub fn allowed(path: &str) -> bool {
    current(|p| {
        let Ok(file) = Path::new(path).canonicalize() else {
            return false;
        };
        file.strip_prefix(&p.root).is_ok_and(|relative| {
            !relative
                .iter()
                .any(|part| part.to_string_lossy().starts_with('.') || part == "node_modules")
        })
    })
    .unwrap_or(true)
}
