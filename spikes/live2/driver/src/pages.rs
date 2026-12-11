use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    path::{Path, PathBuf},
};

use crate::engine::now;

pub(crate) struct Pages {
    pub(crate) revision: usize,
    pub(crate) complete: bool,
    pub(crate) trace: Vec<Value>,
    committed: Vec<Value>,
    candidates: BTreeMap<usize, Value>,
    published: BTreeMap<usize, String>,
    cached: BTreeMap<usize, Value>,
    rasterized: Vec<usize>,
    assets: PathBuf,
    format: &'static str,
}

impl Pages {
    pub(crate) fn new(root: &Path, format: &'static str, received: i64) -> Result<Self> {
        let assets = root.join("assets");
        fs::create_dir(&assets)?;
        Ok(Self {
            revision: 1,
            complete: false,
            trace: vec![json!(["received", received])],
            committed: vec![],
            candidates: BTreeMap::new(),
            published: BTreeMap::new(),
            cached: BTreeMap::new(),
            rasterized: vec![],
            assets,
            format,
        })
    }
    pub(crate) fn begin(&mut self, revision: usize, received: i64) -> Result<()> {
        if !self.complete {
            println!("{}", json!({"event":"cancelled","revision":self.revision}));
        }
        self.revision = revision;
        self.complete = false;
        self.trace = vec![json!(["received", received])];
        self.candidates.clear();
        self.published.clear();
        self.rasterized.clear();
        let used: BTreeSet<_> = self
            .committed
            .iter()
            .chain(self.cached.values())
            .filter_map(|p| p["image"].as_str())
            .map(Path::new)
            .collect();
        for entry in fs::read_dir(&self.assets)? {
            let path = entry?.path();
            if !used.contains(path.as_path()) {
                fs::remove_file(path)?;
            }
        }
        Ok(())
    }

    pub(crate) fn raw_preview(&mut self, dir: &Path, event: &[Value]) -> Result<()> {
        let i = index(&event[1])?;
        self.published.insert(
            i,
            event[6]
                .as_str()
                .context("visible pixel digest")?
                .to_owned(),
        );
        let image = dir.join(format!("page-{i}.qoi.ppm"));
        let page = json!({"event":"visible", "revision":self.revision, "page":i,
            "hash":event[6], "image":image, "format":"ppm"});
        self.trace.push(json!(event));
        self.trace.push(json!(["visible", now()]));
        println!("{page}");
        Ok(())
    }

    pub(crate) fn render(&mut self, dir: &Path, event: &[Value]) -> Result<()> {
        let i = index(&event[1])?;
        let hash = event[6].as_str().context("missing pixel digest")?;
        let basename = if event[7] == true {
            "visible".into()
        } else {
            format!("page-{i}")
        };
        let source = dir.join(format!("{basename}.{}", self.format));
        let image = self.assets.join(format!("{hash}.{}", self.format));
        fs::rename(source, &image)?;
        let page = self.asset(i, hash);
        self.cached.insert(i, page.clone());
        self.candidates.insert(i, page);
        self.rasterized.push(i);
        self.trace.push(json!(event));
        Ok(())
    }

    fn asset(&self, i: usize, hash: &str) -> Value {
        let image = self.assets.join(format!("{hash}.{}", self.format));
        json!({"index":i,"hash":hash,"image":image,"format":self.format,self.format:image})
    }

    pub(crate) fn reuse(&mut self, i: usize) -> Result<()> {
        self.candidates.insert(
            i,
            self.cached
                .get(&i)
                .context("missing retained pixels")?
                .clone(),
        );
        Ok(())
    }

    pub(crate) fn publish(&mut self, i: usize, visible: bool, progressive: bool) -> Result<()> {
        let page = self.candidates.get(&i).context("page before render")?;
        let mut event = page.clone();
        event["revision"] = json!(self.revision);
        event["page"] = json!(i);
        if visible {
            event["event"] = json!("visible");
            self.trace.push(json!(["visible", now()]));
            println!("{event}");
        }
        let changed = progressive && self.committed.get(i - 1) != Some(page);
        if changed {
            event["event"] = json!("page");
            println!("{event}");
        }
        if visible || changed {
            self.published.insert(
                i,
                page["hash"]
                    .as_str()
                    .context("published pixel digest")?
                    .to_owned(),
            );
        }
        Ok(())
    }

    pub(crate) fn finish(&mut self, first: usize, count: usize, log: &[String]) -> Result<()> {
        let mut diagnostics: Vec<_> = log
            .iter()
            .filter(|s| s.trim_start().starts_with('!'))
            .map(|s| json!({"severity":"error","message":s}))
            .collect();
        if count == 0 && diagnostics.is_empty() {
            diagnostics.push(json!({"severity":"error","message":"empty document"}));
        }
        let updated = if diagnostics.is_empty() {
            ensure!(first <= count, "invalid rollback");
            self.cached.retain(|&i, _| i <= count);
            (1..=count)
                .map(|i| {
                    let source = if i <= first {
                        &self.cached
                    } else {
                        &self.candidates
                    };
                    source.get(&i).cloned().context("final page missing")
                })
                .collect::<Result<Vec<_>>>()?
        } else {
            let mut mixed = self.committed.clone();
            for (&i, hash) in &self.published {
                let page = self.asset(i, hash);
                if i == mixed.len() + 1 {
                    mixed.push(page);
                } else {
                    *mixed.get_mut(i - 1).context("gap in published pages")? = page;
                }
            }
            mixed
        };
        let changed: Vec<_> = updated
            .iter()
            .enumerate()
            .filter_map(|(i, p)| (self.committed.get(i) != Some(p)).then_some(i + 1))
            .collect();
        self.committed = updated;
        self.trace.push(json!(["frame", now()]));
        println!(
            "{}",
            json!({"event":"frame","revision":self.revision,"pages":self.committed,"changed":changed,"diagnostics":diagnostics,"timings":{"rasterized":self.rasterized,"trace":self.trace}})
        );
        self.complete = true;
        Ok(())
    }
}

pub(crate) fn index(value: &Value) -> Result<usize> {
    Ok(usize::try_from(
        value.as_u64().context("expected nonnegative integer")?,
    )?)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn late_error_keeps_published_page_and_last_good_tail() -> Result<()> {
        let dir = tempfile::tempdir()?;
        let mut pages = Pages::new(dir.path(), "qoi", 0)?;
        let old_tail = pages.asset(2, "old-tail");
        pages.committed = vec![pages.asset(1, "old-first"), old_tail.clone()];
        pages.published.insert(1, "new-first".to_owned());
        pages.candidates.insert(2, pages.asset(2, "unpublished"));
        pages.finish(0, 2, &["! Late error".to_owned()])?;
        assert_eq!(pages.committed, [pages.asset(1, "new-first"), old_tail]);
        Ok(())
    }
}
