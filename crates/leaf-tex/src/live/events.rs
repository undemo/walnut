use super::{Live, LiveEvent, LivePage, process::now};
use crate::{TexError, diagnostics, engine::PreviewFrame};
use leaf_core::Diagnostic;
use serde_json::{Value, json};
use std::{
    fs,
    sync::mpsc::RecvTimeoutError,
    time::{Duration, Instant},
};

fn number(event: &[Value], field: usize) -> Result<usize, TexError> {
    event
        .get(field)
        .and_then(Value::as_u64)
        .and_then(|v| usize::try_from(v).ok())
        .ok_or_else(|| TexError::Live("malformed engine index".into()))
}

impl Live {
    pub(super) fn receive(&mut self, wait: Duration) -> Result<bool, TexError> {
        let child = self
            .process
            .as_ref()
            .ok_or_else(|| TexError::Live("engine is not running".into()))?;
        let limit = if self.run.bootstrapping { 60 } else { 15 };
        match child.rx.recv_timeout(wait) {
            Ok(event) => {
                self.event(event?)?;
                Ok(true)
            }
            Err(RecvTimeoutError::Disconnected) => Err(TexError::Live("engine exited".into())),
            Err(RecvTimeoutError::Timeout)
                if (!self.run.ended || !self.pending.is_empty())
                    && self.last_progress.elapsed() > Duration::from_secs(limit) =>
            {
                Err(TexError::Live(format!(
                    "engine made no progress for {limit} seconds"
                )))
            }
            Err(RecvTimeoutError::Timeout) => Ok(false),
        }
    }
    fn event(&mut self, e: Vec<Value>) -> Result<(), TexError> {
        let Some(tag) = e.first().and_then(Value::as_str) else {
            return Err(TexError::Live("missing engine event".into()));
        };
        match tag {
            "append-lines" if e.get(1) == Some(&json!("out")) => self.append_log(&e),
            "truncate-lines" if e.get(1) == Some(&json!("out")) => {
                let length = number(&e, 2)?;
                self.log.truncate(length);
                self.first_error = self.first_error.filter(|i| *i < length);
            }
            "leaf-command" => self.ack(&e)?,
            "leaf-pixels" if self.accept_pages() => self.capture(&e, true)?,
            "leaf-reuse" if self.accept_pages() => {
                self.run.reused.insert(number(&e, 1)?);
            }
            "leaf-render" => self.capture(&e, false)?,
            "leaf-page" | "leaf-visible" if self.accept_pages() => {
                let index = number(&e, 1)?;
                let visible = tag == "leaf-visible" || e.get(2) == Some(&Value::Bool(true));
                self.publish_capture(index, visible)?;
            }
            "leaf-frame" => self.end_frame(number(&e, 2)?)?,
            _ => {}
        }
        if tag.starts_with("leaf-") {
            self.run.bootstrapping = false;
            self.last_progress = Instant::now();
            if tag != "leaf-frame" {
                self.run.trace.push(Value::Array(e));
            }
        }
        Ok(())
    }
    fn publish_capture(&mut self, index: usize, visible: bool) -> Result<(), TexError> {
        let page = self
            .pages
            .current
            .get(&index)
            .cloned()
            .ok_or_else(|| TexError::Live("page without capture".into()))?;
        self.publish(page, visible);
        Ok(())
    }
    fn accept_pages(&self) -> bool {
        self.run.revision == self.desired && self.first_error.is_none() && !self.pages.sealed
    }
    fn append_log(&mut self, e: &[Value]) {
        for line in e.iter().skip(2).filter_map(Value::as_str) {
            if line.trim_start().starts_with('!') {
                self.first_error.get_or_insert(self.log.len());
                self.pages.sealed = true;
            }
            self.log.push(line.into());
        }
    }
    fn ack(&mut self, e: &[Value]) -> Result<(), TexError> {
        let serial = u32::try_from(number(e, 2)?)
            .map_err(|_| TexError::Live("engine revision overflow".into()))?;
        if serial != self.run.serial + 1 {
            return Err(TexError::Live("out-of-order engine revision".into()));
        }
        if let Some(child) = &self.process {
            fs::remove_dir_all(child.output.path().join(self.run.serial.to_string()))?;
        }
        let (revision, received, stamp) = self
            .pending
            .pop_front()
            .ok_or_else(|| TexError::Live("unexpected engine revision".into()))?;
        self.reset_run(revision, serial, received);
        self.run
            .trace
            .push(json!(["source-ready", received, stamp]));
        Ok(())
    }
    fn capture(&mut self, e: &[Value], raw: bool) -> Result<(), TexError> {
        let index = number(e, 1)?;
        let key = e
            .get(6)
            .and_then(Value::as_str)
            .ok_or_else(|| TexError::Live("missing pixel key".into()))?;
        let dir = self
            .process
            .as_ref()
            .ok_or_else(|| TexError::Live("no child".into()))?
            .output
            .path()
            .join(self.run.serial.to_string());
        let file = if raw {
            format!("page-{index}.qoi.ppm")
        } else if e.get(7) == Some(&Value::Bool(true)) {
            "visible.qoi".into()
        } else {
            format!("page-{index}.qoi")
        };
        let p = LivePage::capture(index, key, self.dpi, dir.join(file))?;
        if raw {
            self.run.raw.push(p.clone());
            self.publish(p, true);
        } else {
            self.pages.current.insert(index, p);
            self.run.rasterized.push(index);
        }
        Ok(())
    }
    fn publish(&mut self, page: LivePage, visible: bool) {
        let changed = self.pages.publish(&page);
        if visible {
            self.run.trace.push(json!(["visible", now()]));
        }
        if visible || changed {
            self.out.push_back(LiveEvent::Page {
                revision: self.run.revision,
                page,
                visible,
                changed,
            });
        }
    }
    pub(super) fn end_frame(&mut self, count: usize) -> Result<(), TexError> {
        self.run.ended = true;
        if self.run.revision != self.desired {
            return Ok(());
        }
        // A checkpoint can lose its output when successive edits roll back past
        // it. A fresh run distinguishes an empty document from a lost page tree.
        if count == 0 && self.run.serial > 1 && self.first_error.is_none() && !self.pages.sealed {
            return Err(TexError::Live("incremental run produced no pages".into()));
        }
        self.pages.sealed |= self.first_error.is_some() || count == 0;
        self.pages.finish(count)?;
        let pages: Vec<_> = self.pages.shown.values().cloned().collect();
        let changed = pages
            .iter()
            .filter(|p| self.run.before.get(&p.page.index) != Some(&p.page.hash))
            .map(|p| p.page.index)
            .collect();
        if self.pages.sealed {
            self.project.flush()?;
        }
        let frame = PreviewFrame {
            revision: self.desired,
            pages: pages.iter().map(|p| p.page.clone()).collect(),
            diagnostics: self.diagnostics(),
        };
        self.run.trace.push(json!(["frame", now()]));
        self.out.push_back(LiveEvent::Frame {
            frame,
            pages,
            changed,
            trace: std::mem::take(&mut self.run.trace),
            rasterized: std::mem::take(&mut self.run.rasterized),
        });
        Ok(())
    }
    fn diagnostics(&self) -> Vec<Diagnostic> {
        if !self.pages.sealed {
            return vec![];
        }
        let path = self.cursor.as_ref().map_or("main.tex", |(path, _)| path);
        diagnostics::live(&self.log, self.project.dir.path(), path)
    }
}
