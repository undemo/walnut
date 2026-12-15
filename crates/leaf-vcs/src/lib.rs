//! Local history for a single project.
#![cfg_attr(unix, forbid(unsafe_code))]
#![cfg_attr(windows, deny(unsafe_code))]
mod commit;
mod diff;
#[cfg(windows)]
#[allow(unsafe_code)]
mod ffi;
mod restore;
pub use gix::ObjectId as Id;
pub use restore::{Plan, Scope, Write};
mod scan;
mod timeline;
mod tree;

pub use commit::{Snapshot, Source};
pub use diff::{File, FileDiff, Revision};
pub use scan::{Scan, ignore_update};
pub use timeline::{Entry, Kind, Page, Summary};
pub use tree::{Overlay, View};

use gix::{ObjectId, Repository};
use std::path::Path;

const REF: &str = "refs/leaf/snapshots";
const CATALOG: &str = ".leaf/blocks.json";
const LIMIT: u64 = 50 * 1024 * 1024;

type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("项目尚未初始化历史")]
    Disabled,
    #[error("历史不可用: {0}")]
    Unavailable(String),
    #[error("无法创建里程碑: {0}")]
    Busy(&'static str),
    #[error("版本已变化，请刷新")]
    Conflict,
    #[error("历史版本不可用")]
    NotFound,
    #[error("原块已丢失，可查看原文或回滚文件")]
    AnchorLost,
    #[error("内容未变化")]
    Unchanged,
    #[error("无法恢复该文件")]
    FileUnavailable,
    #[error("无效的历史请求")]
    Invalid,
    #[error("文件超过 50 MiB: {0}")]
    TooLarge(String),
    #[error(transparent)]
    Git(#[from] gix::Error),
    #[error(transparent)]
    Io(#[from] std::io::Error),
    #[error(transparent)]
    Json(#[from] serde_json::Error),
    #[error(transparent)]
    Blocks(#[from] leaf_blocks::Error),
}

/// Open only a repository physically rooted at the selected project.
pub struct History {
    repo: Repository,
    cache: std::cell::RefCell<tree::Cache>,
}

impl History {
    /// # Errors
    /// Rejects bare repositories, gitfiles and indirect worktrees.
    pub fn open(root: &Path) -> Result<Self> {
        let root = root.canonicalize()?;
        let dir = root.join(".git");
        if !dir.try_exists()? && !dir.is_symlink() {
            if root.join("HEAD").exists() && root.join("objects").is_dir() {
                return Err(Error::Unavailable("裸仓库".into()));
            }
            return Err(Error::Disabled);
        }
        if !dir.symlink_metadata()?.is_dir() {
            return Err(Error::Unavailable(".git".into()));
        }
        let mut repo = gix::open_opts(&dir, gix::open::Options::default().open_path_as_is(true))?;
        if repo.workdir() != Some(root.as_path()) || repo.common_dir() != dir {
            return Err(Error::Unavailable("工作目录不匹配".into()));
        }
        repo.committer_or_set_fallback("Leaf", "leaf@localhost")?;
        Ok(Self {
            repo,
            cache: std::cell::RefCell::default(),
        })
    }
    /// Initialize without creating a branch commit or editing project files.
    /// # Errors
    /// Fails if the directory isn't writable or already contains an invalid repository.
    pub fn init(root: &Path) -> Result<Self> {
        match Self::open(root) {
            Err(Error::Disabled) => {
                gix::init(root)?;
                Self::open(root)
            }
            r => r,
        }
    }
    fn head(&self) -> Result<Option<ObjectId>> {
        Ok(self.repo.head()?.id().map(gix::Id::detach))
    }
    fn tip(&self) -> Result<Option<ObjectId>> {
        self.repo
            .try_find_reference(REF)?
            .map(|r| r.try_id().map(gix::Id::detach).ok_or(Error::Conflict))
            .transpose()
    }
}
