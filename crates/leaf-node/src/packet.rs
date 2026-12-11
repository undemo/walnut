use crate::{blocking, engine_error, failure};
use leaf_tex::{
    engine::{FullBuild, PreviewEngine, PreviewFrame},
    live::LivePage,
};
use napi::{Result, bindgen_prelude::Buffer};
use napi_derive::napi;
use serde_json::{Value, json};
use std::sync::{Arc, Mutex};

#[derive(Clone)]
enum Image {
    Live(LivePage),
    Full(Arc<FullBuild>, String),
}

/// Immutable renderer lease. HTTP can keep its own reference across a frame change.
#[napi]
pub struct NativeImage {
    inner: Mutex<Option<Image>>,
}
#[napi]
impl NativeImage {
    #[napi]
    pub async fn render(&self, scale: f64) -> Result<Buffer> {
        let image = self
            .inner
            .lock()
            .map_err(failure)?
            .clone()
            .ok_or_else(|| failure("released image"))?;
        blocking(move || {
            match image {
                Image::Live(page) => page.png(scale),
                Image::Full(engine, hash) => engine.render_page(&hash, scale),
            }
            .map(Buffer::from)
            .map_err(engine_error)
        })
        .await
    }
    #[napi]
    pub fn release(&self) -> Result<()> {
        self.inner.lock().map_err(failure)?.take();
        Ok(())
    }
}
#[napi(object, object_from_js = false)]
pub struct NativePacket {
    #[napi(ts_type = "unknown")]
    pub data: Value,
    pub images: Vec<NativeImage>,
}
impl NativePacket {
    pub(crate) fn live(data: Value, pages: Vec<LivePage>) -> Self {
        Self {
            data,
            images: pages
                .into_iter()
                .map(|p| NativeImage {
                    inner: Mutex::new(Some(Image::Live(p))),
                })
                .collect(),
        }
    }
    pub(crate) fn full(frame: &PreviewFrame, engine: &Arc<FullBuild>) -> Self {
        Self {
            data: json!({"kind":"frame","frame":frame}),
            images: frame
                .pages
                .iter()
                .map(|p| NativeImage {
                    inner: Mutex::new(Some(Image::Full(engine.clone(), p.hash.clone()))),
                })
                .collect(),
        }
    }
}
