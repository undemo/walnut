use crate::{
    blocking,
    documents::NativeCatalog,
    versions::{self, NativePlan, failure, id},
};
use leaf_vcs::{Error, History, Overlay, Scan, Scope, Source, View};
use napi::Result;
use napi_derive::napi;
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    path::Path,
    sync::{Arc, Mutex},
};

#[napi]
pub struct NativeHistory {
    repo: Arc<Mutex<History>>,
}
#[napi]
pub struct NativeScan {
    inner: Arc<Scan>,
}
#[napi]
impl NativeScan {
    #[napi(getter)]
    pub fn oversized(&self) -> Vec<String> {
        self.inner.oversized.iter().cloned().collect()
    }
}
#[napi]
pub struct NativeView {
    inner: Arc<View>,
}

#[napi]
#[must_use]
pub fn ignore_update(text: String) -> Option<String> {
    leaf_vcs::ignore_update(&text)
}

impl NativeHistory {
    async fn run<T: Send + 'static>(
        &self,
        task: impl FnOnce(&History) -> Result<T> + Send + 'static,
    ) -> Result<T> {
        let repo = self.repo.clone();
        blocking(move || {
            let h = repo.lock().map_err(crate::failure)?;
            task(&h)
        })
        .await
    }
}

#[napi]
impl NativeHistory {
    #[napi(factory)]
    pub async fn open(root: String, init: bool) -> Result<Self> {
        blocking(move || {
            let root = Path::new(&root);
            let h = if init {
                History::init(root)
            } else {
                History::open(root)
            }
            .map_err(failure)?;
            Ok(Self {
                repo: Arc::new(Mutex::new(h)),
            })
        })
        .await
    }

    #[napi]
    pub async fn scan(&self, required: Option<Vec<String>>) -> Result<NativeScan> {
        self.run(move |h| {
            Ok(NativeScan {
                inner: Arc::new(
                    h.scan_including(&required.unwrap_or_default())
                        .map_err(failure)?,
                ),
            })
        })
        .await
    }

    #[napi]
    pub async fn capture(
        &self,
        scan: &NativeScan,
        unsaved: HashMap<String, String>,
        blocks: &NativeCatalog,
    ) -> Result<NativeView> {
        let scan = scan.inner.clone();
        let catalog = blocks.0.clone();
        self.run(move |h| {
            let overlay = Overlay {
                unsaved: unsaved
                    .into_iter()
                    .map(|(p, s)| (p, s.into_bytes()))
                    .collect(),
                catalog: Some((*catalog).clone()),
            };
            Ok(NativeView {
                inner: Arc::new(h.capture((*scan).clone(), overlay).map_err(failure)?),
            })
        })
        .await
    }

    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn list(
        &self,
        path: Option<String>,
        cursor: Option<String>,
        limit: Option<u32>,
    ) -> Result<Value> {
        self.run(move |h| {
            let page = h
                .list(
                    path.as_deref(),
                    cursor.as_deref(),
                    limit.unwrap_or(30) as usize,
                )
                .map_err(failure)?;
            let entries: Vec<_> = page.entries.into_iter().map(versions::entry).collect();
            Ok(json!({ "entries": entries, "next": page.next }))
        })
        .await
    }

    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn diff(
        &self,
        from: String,
        to: String,
        path: Option<String>,
        current: Option<&NativeView>,
    ) -> Result<Value> {
        let view = current.map(|v| v.inner.clone());
        self.run(move |h| {
            let revision = |s: &str| versions::version(s, view.as_deref());
            let files = h
                .diff(revision(&from)?, revision(&to)?, path.as_deref())
                .map_err(failure)?;
            let files = files
                .into_iter()
                .map(versions::diff)
                .collect::<Result<Vec<_>>>()?;
            Ok(json!({
                "files": files,
                "currentTree": view.map(|v| v.tree.to_string())
            }))
        })
        .await
    }

    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn snapshot(&self, view: &NativeView, source: String) -> Result<Value> {
        let view = view.inner.clone();
        self.run(move |h| {
            let source: Source = serde_json::from_value(json!(source)).map_err(crate::failure)?;
            let s = h.snapshot(&view, source).map_err(failure)?;
            if source == Source::RestoreBefore {
                return Ok(json!(s.entry.id.to_string()));
            }
            Ok(versions::snapshot(s))
        })
        .await
    }

    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn milestone(&self, view: &NativeView, name: String) -> Result<Value> {
        let view = view.inner.clone();
        self.run(move |h| Ok(versions::entry(h.milestone(&view, &name).map_err(failure)?)))
            .await
    }

    #[napi]
    pub async fn plan(
        &self,
        view: &NativeView,
        current_tree: String,
        entry: String,
        path: Option<String>,
        block_id: Option<String>,
    ) -> Result<NativePlan> {
        let view = view.inner.clone();
        self.run(move |h| {
            let scope = match (path, block_id) {
                (None, None) => Scope::Project,
                (Some(path), None) => Scope::File(path),
                (Some(path), Some(id)) => Scope::Block { path, id },
                (None, Some(_)) => return Err(failure(Error::Invalid)),
            };
            Ok(h.plan(&view, id(&current_tree)?, id(&entry)?, scope)
                .map_err(failure)?
                .into())
        })
        .await
    }

    #[napi]
    pub async fn after_tree(
        &self,
        view: &NativeView,
        tree: String,
        blocks: &NativeCatalog,
    ) -> Result<String> {
        let view = view.inner.clone();
        let catalog = blocks.0.clone();
        self.run(move |h| {
            Ok(h.after_tree(&view, id(&tree)?, (*catalog).clone())
                .map_err(failure)?
                .to_string())
        })
        .await
    }
}
