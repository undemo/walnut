use crate::{
    Cancellation, blocking, engine_error, failure,
    live::{NativeSource, files},
    location::NativeLocator,
    packet::NativePacket,
};
use leaf_tex::{convergence::Convergence, engine::FullBuild};
use napi::{Result, bindgen_prelude::Buffer};
use napi_derive::napi;
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{Arc, Mutex},
};
#[napi]
pub struct NativeBuild {
    engine: Arc<FullBuild>,
    pub(crate) result: Arc<Convergence>,
    location: Mutex<Option<tempfile::TempDir>>,
    root: std::path::PathBuf,
}
#[napi]
impl NativeBuild {
    #[napi(factory)]
    pub async fn run(
        root: String,
        revision: u32,
        dpi: u16,
        fallback: bool,
        cancel: &Cancellation,
        fonts: Option<Vec<NativeSource>>,
    ) -> Result<Self> {
        let token = cancel.inner.clone();
        blocking(move || {
            let mut engine = FullBuild::at_density(Path::new(&root), dpi).map_err(engine_error)?;
            engine.font_files = files(fonts);
            let mut result = engine
                .converge(revision, fallback, &token)
                .map_err(engine_error)?;
            Ok(Self {
                engine: Arc::new(engine),
                location: Mutex::new(result.location.take()),
                root: root.into(),
                result: Arc::new(result),
            })
        })
        .await
    }
    #[napi]
    pub fn frame(&self) -> NativePacket {
        NativePacket::full(&self.result.frame, &self.engine)
    }
    #[napi]
    pub fn read_sync(&self) -> Buffer {
        self.result.synctex.clone().into()
    }
    #[napi]
    pub async fn restore_locator(
        root: String,
        pdf: Buffer,
        sync: Buffer,
        paths: Vec<String>,
        cancel: &Cancellation,
    ) -> Result<NativeLocator> {
        let token = cancel.inner.clone();
        blocking(move || {
            let dir = tempfile::tempdir().map_err(failure)?;
            std::fs::write(dir.path().join("main.pdf"), &pdf).map_err(failure)?;
            std::fs::write(dir.path().join("main.synctex.gz"), &sync).map_err(failure)?;
            leaf_tex::location::LocatedPdf::from_fullbuild(
                dir,
                Path::new(&root),
                &paths.into_iter().collect(),
                &token,
            )
            .map(NativeLocator::pdf)
            .map_err(failure)
        })
        .await
    }
    /// Return the full vector document of this build on demand.
    #[napi]
    pub async fn read_pdf(&self) -> Result<Buffer> {
        let result = self.result.clone();
        blocking(move || result.read_pdf().map(Buffer::from).map_err(engine_error)).await
    }
    #[napi]
    pub async fn prepare(
        &self,
        paths: Vec<String>,
        cancel: &Cancellation,
    ) -> Result<Option<NativeLocator>> {
        let Some(dir) = self.location.lock().map_err(failure)?.take() else {
            return Ok(None);
        };
        let token = cancel.inner.clone();
        let root = self.root.clone();
        blocking(move || {
            Ok(Some(NativeLocator::pdf(
                leaf_tex::location::LocatedPdf::from_fullbuild(
                    dir,
                    &root,
                    &paths.into_iter().collect(),
                    &token,
                )
                .map_err(failure)?,
            )))
        })
        .await
    }
    #[napi(getter, ts_return_type = "unknown")]
    pub fn stats(&self) -> Value {
        json!({"passes":self.result.passes,"bibliography":self.result.bibliography})
    }
    /// Input files from the completed PDF, absent when TeX failed.
    #[napi(getter)]
    pub fn inputs(&self) -> Option<Vec<String>> {
        self.result.inputs.clone()
    }
}
