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
        if !image.exists() {
            fs::copy(&source, &image)?;
        }
        fs::remove_file(source)?;
        let page =
            json!({"index":i,"hash":hash,"image":image,"format":self.format,self.format:image});
        self.cached.insert(i, page.clone());
        self.candidates.insert(i, page);
        self.rasterized.push(i);
        self.trace.push(json!(event));
        Ok(())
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
        if progressive && self.committed.get(i - 1) != Some(page) {
            event["event"] = json!("page");
            println!("{event}");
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
        let mut changed = Vec::new();
        if diagnostics.is_empty() {
            ensure!(
                first <= count && first <= self.committed.len(),
                "invalid rollback"
            );
            let mut updated = self.committed[..first].to_vec();
            for i in first + 1..=count {
                let page = self.candidates.get(&i).context("final page missing")?;
                if self.committed.get(i - 1) != Some(page) {
                    changed.push(i);
                }
                updated.push(page.clone());
            }
            self.committed = updated;
            self.cached.retain(|&i, _| i <= count);
        }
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
