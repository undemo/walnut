use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};

#[derive(Default)]
pub(crate) struct Sources(BTreeMap<PathBuf, String>);

impl Sources {
    pub(crate) fn apply(&mut self, root: &Path, edit: &mut Value, initial: bool) -> Result<&str> {
        let name = edit["path"].as_str().context("missing path")?;
        let requested = root.join(name);
        let path = match requested.canonicalize() {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound && edit["op"] == "open" => {
                // A client can open a new source under an existing project directory.
                let parent = requested.parent().context("missing source directory")?;
                parent
                    .canonicalize()?
                    .join(requested.file_name().context("missing filename")?)
            }
            resolved => resolved?,
        };
        ensure!(path.starts_with(root), "path outside project");
        if edit["op"] == "open" {
            let text = edit["text"].as_str().context("missing text")?;
            if initial || !path.exists() {
                fs::write(&path, text)?;
            }
            return Ok(self.0.entry(path).insert_entry(text.to_owned()).into_mut());
        }
        ensure!(
            edit["op"] == "change" && !initial,
            "expected open before change"
        );
        let source = match self.0.entry(path) {
            std::collections::btree_map::Entry::Occupied(e) => e.into_mut(),
            std::collections::btree_map::Entry::Vacant(e) => {
                let text = fs::read_to_string(e.key())?;
                e.insert(text)
            }
        };
        let from = usize::try_from(edit["from"].as_u64().context("missing from")?)?;
        let to = usize::try_from(edit["to"].as_u64().context("missing to")?)?;
        let old = source.get(from..to).context("invalid UTF-8 range")?;
        let new = edit["text"].as_str().context("missing text")?;
        let shared: usize = old
            .chars()
            .zip(new.chars())
            .take_while(|(a, b)| a == b)
            .map(|(a, _)| a.len_utf8())
            .sum();
        let replacement = new[shared..].to_owned();
        source.replace_range(from + shared..to, &replacement);
        edit["start_byte"] = json!(from + shared);
        edit["remove_bytes"] = json!(to - from - shared);
        edit["delta"] = json!(replacement);
        Ok(source)
    }
}
