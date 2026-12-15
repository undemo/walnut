use crate::build::NativeBuild;
use crate::location::{NativeFrozen, NativeLocator};
use crate::{Cancellation, blocking, engine_error, failure, packet::NativePacket};
use leaf_tex::live::{Candidate, Live, LiveEvent, LocationRequest};
use napi::Result;
use napi_derive::napi;
use serde_json::json;
use std::{
    path::Path,
    sync::{
        Arc, Mutex, MutexGuard,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

#[napi(object)]
pub struct NativeSource {
    pub path: String,
    pub text: String,
}
pub(crate) fn files(sources: Option<Vec<NativeSource>>) -> Vec<(String, String)> {
    sources
        .unwrap_or_default()
        .into_iter()
        .map(|s| (s.path, s.text))
        .collect()
}

#[napi(object)]
pub struct SourceLines {
    pub path: String,
    pub lines: Vec<u32>,
}

#[napi(object)]
pub struct MapOptions {
    pub source: Option<SourceLines>,
    pub retained: bool,
    pub page: Option<u32>,
    pub hash: Option<String>,
    pub wait_ms: u32,
}

struct Session {
    engine: Mutex<Live>,
    reader: Mutex<()>,
    waiting: AtomicBool,
}
impl Session {
    fn lock(&self) -> Result<MutexGuard<'_, Live>> {
        self.engine.lock().map_err(failure)
    }
    fn capture(
        &self,
        revision: u32,
        options: &MapOptions,
        deadline: Instant,
    ) -> Result<Option<LocationRequest>> {
        let _reader = self.reader.lock().map_err(failure)?;
        self.waiting.store(true, Ordering::Release);
        let live = self.lock();
        self.waiting.store(false, Ordering::Release);
        let live = live?;
        if Instant::now() >= deadline {
            return Ok(None);
        }
        let point = options
            .page
            .zip(options.hash.as_deref())
            .map(|(p, h)| (p as usize, h));
        live.location_map(revision, point, options.retained)
            .map_err(failure)
    }
    fn next(&self, cancel: &leaf_tex::CancelToken) -> Result<Option<NativePacket>> {
        let mut live = self.lock()?;
        loop {
            if self.waiting.load(Ordering::Acquire) {
                drop(live);
                // The requesting reader owns this gate until it acquires the engine.
                drop(self.reader.lock().map_err(failure)?);
                live = self.lock()?;
            }
            if let std::task::Poll::Ready(event) = live.poll_until(cancel).map_err(engine_error)? {
                return Ok(event.map(packet));
            }
        }
    }
}

/// Blocking workers deliver ordered page events and release the session when an edit is cancelled.
#[napi]
pub struct NativeLive {
    engine: Arc<Session>,
}
#[napi]
impl NativeLive {
    #[napi(factory)]
    pub async fn open(root: String, dpi: u16, fonts: Option<Vec<NativeSource>>) -> Result<Self> {
        blocking(move || {
            Ok(Self {
                engine: Arc::new(Session {
                    engine: Mutex::new(
                        Live::with_fonts(Path::new(&root), dpi, &files(fonts))
                            .map_err(engine_error)?,
                    ),
                    reader: Mutex::default(),
                    waiting: AtomicBool::default(),
                }),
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
                .lock()?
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
            let Some(token) = token else {
                let event = engine.lock()?.poll(Duration::ZERO).map_err(engine_error)?;
                return Ok(event.map(packet));
            };
            engine.next(&token)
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
                .lock()?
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
        let mut engine = self.engine.lock()?;
        let next = candidate
            .inner
            .try_lock()
            .map_err(failure)?
            .take()
            .ok_or_else(|| failure("candidate already used"))?;
        engine.promote(next).map_err(engine_error)
    }
    #[napi]
    pub async fn location_map(
        &self,
        revision: u32,
        paths: Vec<String>,
        cancel: &Cancellation,
        options: MapOptions,
    ) -> Result<Option<NativeLocator>> {
        let deadline = Instant::now() + Duration::from_millis(u64::from(options.wait_ms));
        let token = cancel.inner.clone();
        let engine = self.engine.clone();
        blocking(move || {
            let Some(request) = engine.capture(revision, &options, deadline)? else {
                return Ok(None);
            };
            Ok(request
                .verified_index(
                    &paths.into_iter().collect(),
                    &token,
                    deadline,
                    options.source.as_ref().map(|s| {
                        (
                            s.path.as_str(),
                            s.lines.iter().map(|&n| n as usize).collect(),
                        )
                    }),
                )
                .map_err(failure)?
                .map(|(i, h)| NativeLocator::live(i, h)))
        })
        .await
    }
    #[napi]
    pub async fn restart(&self, revision: u32) -> Result<()> {
        let engine = self.engine.clone();
        blocking(move || engine.lock()?.restart(revision).map_err(engine_error)).await
    }

    #[napi]
    pub async fn stop(&self) -> Result<()> {
        let engine = self.engine.clone();
        blocking(move || engine.lock()?.stop().map_err(engine_error)).await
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
    pub fn freeze(&self) -> Result<Option<NativeFrozen>> {
        let guard = self.inner.try_lock().map_err(failure)?;
        let next = guard
            .as_ref()
            .ok_or_else(|| failure("candidate already used"))?;
        Ok(next
            .freeze_location()
            .map_err(failure)?
            .map(|v| NativeFrozen {
                ticket: Mutex::new(Some(v)),
            }))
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
