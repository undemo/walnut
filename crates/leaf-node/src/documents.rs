use crate::{blocking, failure};
use leaf_blocks::library::{Library, Snapshot};
use leaf_core::{TextRange, anchor, block::Anchor, text::Utf16Index};
use napi::Result;
use napi_derive::napi;
use serde_json::{Value, json};
use std::{
    path::Path,
    sync::{Arc, Mutex},
};

#[napi(object)]
pub struct NativeSplice {
    pub from: u32,
    pub to: u32,
    pub insert: String,
}
#[napi(object)]
pub struct NativeWrite {
    pub path: String,
    pub text: String,
    pub edits: Option<Vec<NativeSplice>>,
    pub entries: Option<String>,
    pub previous: Option<String>,
}
impl NativeWrite {
    fn apply(self, docs: &mut Library) -> Result<()> {
        if let Some(entries) = self.entries {
            return docs
                .restore(
                    &self.path,
                    &self.text,
                    serde_json::from_str(&entries).map_err(failure)?,
                )
                .map_err(failure);
        }
        let Some(edits) = self.edits else {
            return docs.update(&self.path, &self.text).map_err(failure);
        };
        let Some(source) = docs.get(&self.path) else {
            return docs.update(&self.path, &self.text).map_err(failure);
        };
        if source.source == self.text {
            return Ok(());
        }
        let index = Utf16Index::new(&source.source);
        let replacements = edits
            .iter()
            .rev()
            .map(|e| {
                let from = index.byte(e.from as usize).ok()?;
                let to = index.byte(e.to as usize).ok()?;
                Some((TextRange { from, to }, e.insert.as_str()))
            })
            .collect::<Option<Vec<_>>>();
        if let Some(changes) = replacements {
            match docs.edit(&self.path, &self.text, &changes) {
                Err(leaf_blocks::Error::InvalidEdit) => {}
                outcome => return outcome.map_err(failure),
            }
        }
        // A disk write can predate the editor's first open notification.
        docs.update(&self.path, &self.text).map_err(failure)
    }
}
#[napi]
pub struct NativeCatalog(pub(crate) Arc<leaf_blocks::Catalog>);

#[napi]
pub struct NativeBlocks {
    pub(crate) library: Arc<Mutex<Library>>,
}
#[napi]
impl NativeBlocks {
    #[napi]
    pub async fn freeze(&self) -> Result<NativeCatalog> {
        let library = self.library.clone();
        blocking(move || {
            Ok(NativeCatalog(Arc::new(
                library.lock().map_err(failure)?.catalog(),
            )))
        })
        .await
    }
    #[napi(factory)]
    pub async fn open(root: String, paths: Vec<String>) -> Result<Self> {
        blocking(move || {
            let mut library = Library::open(Path::new(&root)).map_err(failure)?;
            library.retain(&paths.into_iter().collect());
            Ok(Self {
                library: Arc::new(Mutex::new(library)),
            })
        })
        .await
    }
    #[napi]
    pub async fn update(
        &self,
        sources: Vec<NativeWrite>,
        removed: Vec<String>,
        save: Option<Vec<String>>,
    ) -> Result<()> {
        let library = self.library.clone();
        blocking(move || {
            let mut docs = library.lock().map_err(failure)?;
            for source in &sources {
                if let Some(from) = &source.previous {
                    docs.move_entries(from, &source.path);
                }
            }
            for path in removed {
                docs.remove(&path);
            }
            for s in sources {
                s.apply(&mut docs)?;
            }
            if let Some(paths) = save {
                docs.save(&paths).map_err(failure)?;
            }
            Ok(())
        })
        .await
    }
    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn blocks(&self, path: String) -> Result<Value> {
        let doc = self.file(&path)?;
        blocking(move || {
            let index = Utf16Index::new(&doc.source);
            let mut list = doc.blocks.clone();
            for b in &mut list {
                b.range = units(&index, b.range)?;
            }
            Ok(json!(list))
        })
        .await
    }
    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn selection(&self, path: String, from: u32, to: u32) -> Result<Value> {
        let doc = self.file(&path)?;
        blocking(move || {
            let index = Utf16Index::new(&doc.source);
            let (Ok(from), Ok(to)) = (index.byte(from as usize), index.byte(to as usize)) else {
                return Ok(Value::Null);
            };
            Ok(json!(anchor::selection(
                &doc.source,
                &doc.blocks,
                TextRange { from, to }
            )))
        })
        .await
    }
    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn resolve(&self, #[napi(ts_arg_type = "unknown")] input: Value) -> Result<Value> {
        let a: Anchor = serde_json::from_value(input).map_err(failure)?;
        let Some(doc) = self.library.lock().map_err(failure)?.get(&a.path) else {
            return Ok(Value::Null);
        };
        blocking(
            move || match anchor::resolve(&doc.source, &doc.blocks, &a) {
                Some(r) => located(&doc.source, &Utf16Index::new(&doc.source), &a.path, r),
                None => Ok(Value::Null),
            },
        )
        .await
    }
    #[napi(ts_return_type = "Promise<unknown>")]
    pub async fn line(&self, path: String, line: u32) -> Result<Value> {
        let doc = self.file(&path)?;
        blocking(move || {
            let mut lines = doc.source.split('\n');
            let mut from = 0;
            for _ in 1..line {
                let Some(prior) = lines.next() else {
                    return Ok(Value::Null);
                };
                from += prior.len() + 1;
            }
            let Some(text) = lines.next() else {
                return Ok(Value::Null);
            };
            let range = TextRange {
                from,
                to: from + text.len(),
            };
            located(&doc.source, &Utf16Index::new(&doc.source), &path, range)
        })
        .await
    }
}
impl NativeBlocks {
    fn file(&self, path: &str) -> Result<Arc<Snapshot>> {
        self.library
            .lock()
            .map_err(failure)?
            .get(path)
            .ok_or_else(|| failure("unknown document"))
    }
}
pub(crate) fn units(index: &Utf16Index, r: TextRange) -> Result<TextRange> {
    Ok(TextRange {
        from: index.units(r.from).map_err(failure)?,
        to: index.units(r.to).map_err(failure)?,
    })
}
pub(crate) fn located(text: &str, index: &Utf16Index, path: &str, r: TextRange) -> Result<Value> {
    let from = 1 + text[..r.from].bytes().filter(|b| *b == b'\n').count();
    let span = &text[r.from..r.to];
    let last = span.strip_suffix('\n').unwrap_or(span);
    let to = from + last.bytes().filter(|b| *b == b'\n').count();
    Ok(json!({"path":path,"range":units(index,r)?,"lineRange":{"from":from,"to":to}}))
}
