use crate::{
    Cancellation, blocking,
    documents::{NativeBlocks, located},
    failure,
};
use leaf_core::{geometry::Rect, text::Utf16Index};
use leaf_synctex::{Hit, Index};
use leaf_tex::{
    live::FrozenLocation,
    location::{LocatedPdf, SourceFile, select},
};
use napi::{Result, bindgen_prelude::Buffer};
use napi_derive::napi;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

#[napi]
pub struct NativeFrozen {
    pub(crate) ticket: Mutex<Option<FrozenLocation>>,
}
#[napi]
impl NativeFrozen {
    #[napi]
    pub fn close(&self) -> Result<()> {
        self.ticket.lock().map_err(failure)?.take();
        Ok(())
    }
    #[napi]
    pub async fn prepare(
        &self,
        paths: Vec<String>,
        cancel: &Cancellation,
    ) -> Result<Option<NativeLocator>> {
        let request = self
            .ticket
            .lock()
            .map_err(failure)?
            .take()
            .ok_or_else(|| failure("released candidate"))?;
        let token = cancel.inner.clone();
        blocking(move || {
            Ok(request
                .prepare(&paths.into_iter().collect(), &token)
                .map_err(failure)?
                .map(NativeLocator::pdf))
        })
        .await
    }
}

enum Map {
    Live(Index, std::collections::BTreeMap<usize, String>),
    Pdf(LocatedPdf),
}
impl Map {
    fn index(&self) -> &Index {
        match self {
            Self::Live(v, _) => v,
            Self::Pdf(v) => &v.index,
        }
    }
    fn encode(&self, hits: Vec<Hit>) -> Value {
        match self {
            Self::Pdf(_) => json!(hits),
            Self::Live(_, hashes) => Value::Array(
                hits.into_iter()
                    .filter_map(|h| {
                        Some(json!({"page":h.page,"rect":h.rect,"hash":hashes.get(&h.page)?}))
                    })
                    .collect(),
            ),
        }
    }
}
#[napi]
pub struct NativeLocator {
    inner: Mutex<Option<Arc<Map>>>,
}
impl NativeLocator {
    pub(crate) fn pdf(pdf: LocatedPdf) -> Self {
        Self {
            inner: Mutex::new(Some(Arc::new(Map::Pdf(pdf)))),
        }
    }
    pub(crate) fn live(map: Index, hashes: std::collections::BTreeMap<usize, String>) -> Self {
        Self {
            inner: Mutex::new(Some(Arc::new(Map::Live(map, hashes)))),
        }
    }
    fn lease(&self) -> Result<Arc<Map>> {
        self.inner
            .lock()
            .map_err(failure)?
            .clone()
            .ok_or_else(|| failure("released locator"))
    }
}
#[napi]
impl NativeLocator {
    #[napi]
    pub fn close(&self) -> Result<()> {
        self.inner.lock().map_err(failure)?.take();
        Ok(())
    }
    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn highlights(&self, path: String, lines: Vec<u32>) -> Result<Value> {
        let map = self.lease()?;
        blocking(move || {
            let lines = lines.into_iter().map(|n| n as usize).collect();
            Ok(map.encode(map.index().highlights(&path, &lines)))
        })
        .await
    }
    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn page_lines(&self, page: u32) -> Result<Value> {
        let map = self.lease()?;
        blocking(move || Ok(json!(map.index().page_lines(page as usize)))).await
    }
    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn backward(&self, page: u32, x: f64, y: f64) -> Result<Value> {
        let map = self.lease()?;
        blocking(move || Ok(json!(map.index().backward(page as usize, x, y)))).await
    }
    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn select(
        &self,
        page: u32,
        width: f64,
        height: f64,
        #[napi(ts_arg_type = "unknown")] rect: Value,
        docs: &NativeBlocks,
        cancel: &Cancellation,
    ) -> Result<Value> {
        let map = self.lease()?;
        let token = cancel.inner.clone();
        let lib = docs.library.clone();
        let rect: Rect = serde_json::from_value(rect).map_err(failure)?;
        blocking(move || {
            let Map::Pdf(pdf) = &*map else {
                return Err(failure("selection pending"));
            };
            let text = pdf
                .text(page as usize, width, height, &token)
                .map_err(failure)?;
            let all = lib.lock().map_err(failure)?.snapshots();
            let files: Vec<_> = all
                .iter()
                .map(|(p, f)| SourceFile {
                    path: p,
                    text: &f.source,
                    blocks: &f.blocks,
                })
                .collect();
            let items = select(&pdf.index, page as usize, &text, rect, &files);
            encode_selection(items, &files)
        })
        .await
    }
}
fn encode_selection(
    items: Vec<leaf_tex::location::Selected>,
    files: &[SourceFile],
) -> Result<Value> {
    let mut output = Vec::new();
    for item in items {
        let src = files
            .iter()
            .find(|f| f.path == item.anchor.path)
            .ok_or_else(|| failure("missing source"))?;
        let mut v = located(src.text, &Utf16Index::new(src.text), src.path, item.range)?;
        v["anchor"] = json!(item.anchor);
        v["confidence"] = json!(item.confidence);
        v["snapshot"] = json!(item.snapshot);
        output.push(v);
    }
    Ok(json!(output))
}
#[napi]
pub async fn crop_snapshot(
    image: Buffer,
    width: f64,
    height: f64,
    #[napi(ts_arg_type = "unknown")] rect: Value,
) -> Result<Buffer> {
    let area = serde_json::from_value(rect).map_err(failure)?;
    blocking(move || {
        Ok(
            leaf_tex::location::crop_snapshot(&image, width, height, area)
                .map_err(failure)?
                .into(),
        )
    })
    .await
}
