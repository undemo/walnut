use crate::documents::units;
use leaf_blocks::history::{Change, Side};
use leaf_core::text::Utf16Index;
use leaf_vcs::{Entry, Error, FileDiff, Id, Kind, Revision, Snapshot, View};
use napi::{Result, bindgen_prelude::Buffer};
use napi_derive::napi;
use serde_json::{Value, json};

pub fn failure(e: Error) -> napi::Error {
    let code = match e {
        Error::Disabled => "history_disabled",
        Error::Conflict => "version_conflict",
        Error::Busy(_) => "history_busy",
        Error::FileUnavailable => "file_unavailable",
        Error::TooLarge(_) => "history_too_large",
        Error::NotFound => "history_not_found",
        Error::Invalid => "invalid_params",
        Error::AnchorLost => "anchor_lost",
        Error::Unchanged => "history_unchanged",
        _ => "history_unavailable",
    };
    napi::Error::from_reason(json!({"code":code,"message":e.to_string()}).to_string())
}

pub fn id(value: &str) -> Result<Id> {
    value.parse().map_err(|_| failure(Error::Invalid))
}

pub fn version<'a>(arg: &str, current: Option<&'a View>) -> Result<Revision<'a>> {
    if arg == "current" {
        return current
            .map(Revision::Current)
            .ok_or_else(|| failure(Error::Invalid));
    }
    Ok(Revision::Commit(id(arg)?))
}

pub fn entry(e: Entry) -> Value {
    let mut value = match e.kind {
        Kind::Snapshot { source, head } => {
            json!({
                "kind": "snapshot", "source": source, "head": head,
                "parent": e.parent.map(|p| p.to_string())
            })
        }
        Kind::Milestone { name, external } => {
            let source = if external { "external" } else { "user" };
            json!({ "kind": "milestone", "source": source, "name": name })
        }
    };
    value["time"] = json!(e.time);
    value["id"] = json!(e.id.to_string());
    value["files"] = json!(e.files);
    value
}

pub fn snapshot(s: Snapshot) -> Value {
    json!({"entry":entry(s.entry),"created":s.created})
}

fn side(side: Option<Side>, index: &Utf16Index) -> Result<Value> {
    let Some(mut s) = side else {
        return Ok(Value::Null);
    };
    s.block.range = units(index, s.block.range)?;
    Ok(json!({"block":s.block,"text":s.text}))
}

fn change(c: Change) -> &'static str {
    match c {
        Change::Added => "added",
        Change::Deleted => "deleted",
        Change::Modified => "modified",
    }
}

pub fn diff(d: FileDiff) -> Result<Value> {
    let [a, b] = d.sources.each_ref().map(|s| Utf16Index::new(s));
    let mut blocks = vec![];
    for block in d.blocks {
        let restore = block
            .restore_id
            .filter(|_| d.restorable)
            .map(|id| json!({"path":d.path,"blockId":id}));
        blocks.push(json!({
            "change": change(block.change),
            "moved": block.moved,
            "restore": restore,
            "before": side(block.before, &a)?,
            "after": side(block.after, &b)?
        }));
    }
    Ok(json!({
        "path": d.path,
        "binary": d.binary,
        "change": change(d.change),
        "blocks": blocks,
        "restore": d.restorable.then(|| json!({ "path": d.path }))
    }))
}

#[napi(object)]
pub struct NativeFileWrite {
    pub path: String,
    pub bytes: Option<Buffer>,
    pub executable: bool,
    pub expected: Option<String>,
    pub entries: Option<String>,
}

#[napi(object)]
pub struct NativePlan {
    pub tree: String,
    #[napi(ts_type = "unknown")]
    pub files: Value,
    pub writes: Vec<NativeFileWrite>,
}

impl From<leaf_vcs::Plan> for NativePlan {
    fn from(plan: leaf_vcs::Plan) -> Self {
        let writes = plan
            .writes
            .into_iter()
            .map(|w| NativeFileWrite {
                path: w.path,
                executable: w.file.as_ref().is_some_and(|f| f.executable),
                bytes: w.file.map(|f| f.bytes.into()),
                expected: w.expected,
                entries: w.entries,
            })
            .collect();
        Self {
            tree: plan.tree.to_string(),
            files: json!(plan.files),
            writes,
        }
    }
}
