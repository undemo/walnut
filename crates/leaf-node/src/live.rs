use crate::{Cancellation, blocking, engine_error, failure, packet::NativePacket};
use leaf_tex::{
    convergence::Convergence,
    engine::FullBuild,
    live::{Candidate, Live, LiveEvent},
};
use napi::Result;
use napi_derive::napi;
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::Duration,
};

#[napi(object)]
pub struct NativeSource {
    pub path: String,
    pub text: String,
}

/// Blocking workers deliver ordered page events and release the session when an edit is cancelled.
#[napi]
pub struct NativeLive {
    engine: Arc<Mutex<Live>>,
}
#[napi]
impl NativeLive {
    #[napi(factory)]
    pub async fn open(root: String, dpi: u16) -> Result<Self> {
        blocking(move || {
            Ok(Self {
                engine: Arc::new(Mutex::new(
                    Live::new(Path::new(&root), dpi).map_err(engine_error)?,
                )),
            })
        })
        .await
    }
    #[napi]
    pub async fn submit(
        &self,
        revision: u32,
        texts: Vec<NativeSource>,
        external: Vec<String>,
        visible: u32,
    ) -> Result<()> {
        let engine = self.engine.clone();
        blocking(move || {
            let texts = texts
                .into_iter()
                .map(|s| (s.path, s.text))
                .collect::<Vec<_>>();
            engine
                .lock()
                .map_err(failure)?
                .submit_inputs(revision, &[], &texts, &external, visible as usize)
                .map_err(engine_error)
        })
        .await
    }
    #[napi]
    pub async fn next(&self, cancel: Option<&Cancellation>) -> Result<Option<NativePacket>> {
        let engine = self.engine.clone();
        let token = cancel.map(|c| c.inner.clone());
        blocking(move || {
            let mut session = engine.lock().map_err(failure)?;
            let event = match token {
                Some(t) => session.next_until(&t),
                None => session.poll(Duration::ZERO),
            }
            .map_err(engine_error)?;
            Ok(event.map(packet))
        })
        .await
    }
    #[napi]
    pub async fn candidate(
        &self,
        revision: u32,
        dpi: u16,
        build: Option<&NativeBuild>,
    ) -> Result<NativeCandidate> {
        let engine = self.engine.clone();
        let aux = build.map(|b| b.result.clone());
        blocking(move || {
            let candidate = engine
                .lock()
                .map_err(failure)?
                .candidate_at(revision, dpi, aux.as_ref().map(|r| r.auxiliary.as_slice()))
                .map_err(engine_error)?;
            Ok(NativeCandidate {
                inner: Arc::new(Mutex::new(Some(candidate))),
            })
        })
        .await
    }
    /// The JS scheduler calls this only after the live and private runs have completed.
    #[napi]
    pub fn promote(&self, candidate: &NativeCandidate) -> Result<()> {
        let mut engine = self.engine.try_lock().map_err(failure)?;
        let next = candidate
            .inner
            .try_lock()
            .map_err(failure)?
            .take()
            .ok_or_else(|| failure("candidate already used"))?;
        engine.promote(next).map_err(engine_error)
    }
    #[napi]
    pub async fn restart(&self, revision: u32) -> Result<()> {
        let engine = self.engine.clone();
        blocking(move || {
            engine
                .lock()
                .map_err(failure)?
                .restart(revision)
                .map_err(engine_error)
        })
        .await
    }

    #[napi]
    pub async fn stop(&self) -> Result<()> {
        let engine = self.engine.clone();
        blocking(move || engine.lock().map_err(failure)?.stop().map_err(engine_error)).await
    }
}

fn packet(event: LiveEvent) -> NativePacket {
    match event {
        LiveEvent::Page { revision, page, .. } => NativePacket::live(
            json!({"kind":"page","revision":revision,"page":page.page}),
            vec![page],
        ),
        LiveEvent::Frame {
            frame,
            pages,
            trace,
            ..
        } => {
            let raster = trace
                .iter()
                .filter(|e| e[0] == "leaf-render")
                .filter_map(|e| e[4].as_u64()?.checked_sub(e[3].as_u64()?))
                .sum();
            NativePacket::live(
                json!({"kind":"frame","frame":frame,"rasterMs":Duration::from_nanos(raster).as_secs_f64()*1000.0}),
                pages,
            )
        }
        LiveEvent::Fault { revision, message } => NativePacket::live(
            json!({"kind":"fault","revision":revision,"message":message}),
            vec![],
        ),
        LiveEvent::Cancelled(revision) => {
            NativePacket::live(json!({"kind":"cancelled","revision":revision}), vec![])
        }
    }
}
#[napi]
pub struct NativeCandidate {
    inner: Arc<Mutex<Option<Candidate>>>,
}
#[napi]
impl NativeCandidate {
    #[napi]
    pub async fn compile(&self, cancel: &Cancellation) -> Result<NativePacket> {
        let inner = self.inner.clone();
        let token = cancel.inner.clone();
        blocking(move || {
            let mut guard = inner.lock().map_err(failure)?;
            let next = guard
                .as_mut()
                .ok_or_else(|| failure("candidate already used"))?;
            let frame = next.compile(&token).map_err(engine_error)?;
            Ok(NativePacket::live(
                json!({"kind":"frame","frame":frame}),
                next.published(),
            ))
        })
        .await
    }
    #[napi]
    pub async fn close(&self) -> Result<()> {
        let inner = self.inner.clone();
        blocking(move || {
            inner.lock().map_err(failure)?.take();
            Ok(())
        })
        .await
    }
}

#[napi]
pub struct NativeBuild {
    engine: Arc<FullBuild>,
    result: Arc<Convergence>,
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
    ) -> Result<Self> {
        let token = cancel.inner.clone();
        blocking(move || {
            let mut engine = FullBuild::at_density(Path::new(&root), dpi).map_err(engine_error)?;
            let result = engine
                .converge(revision, fallback, &token)
                .map_err(engine_error)?;
            Ok(Self {
                engine: Arc::new(engine),
                result: Arc::new(result),
            })
        })
        .await
    }
    #[napi]
    pub fn frame(&self) -> NativePacket {
        NativePacket::full(&self.result.frame, &self.engine)
    }
    #[napi(getter, ts_return_type = "unknown")]
    pub fn stats(&self) -> Value {
        json!({"passes":self.result.passes,"bibliography":self.result.bibliography})
    }
}
