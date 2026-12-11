//! Validate sequential UTF-8 edits against the previous edit's text before publication.
use super::files::Project;
use crate::TexError;
use base64::{Engine as _, engine::general_purpose::STANDARD};
use leaf_core::FileChange;
use serde_json::{Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub(super) struct Batch {
    pub(super) texts: BTreeMap<String, String>,
    pub(super) commands: Vec<Value>,
    pub(super) cursor: Option<(String, usize)>,
}

pub(super) fn paragraph(text: &str, cursor: usize) -> Result<usize, TexError> {
    let prefix = text
        .get(..cursor)
        .ok_or_else(|| TexError::Live("invalid cursor".into()))?;
    Ok(prefix.rfind("\n\n").map_or(0, |n| n + 2))
}

impl Batch {
    pub(super) fn edit(
        &mut self,
        project: &Project,
        opened: &BTreeSet<String>,
        change: &FileChange,
        visible: usize,
        cursor: Option<usize>,
    ) -> Result<(), TexError> {
        let path = &change.path;
        let known = self.texts.contains_key(path) || opened.contains(path);
        let mut text = match self.texts.remove(path) {
            Some(staged) => staged,
            None => project.text(path)?,
        };
        let old = text
            .get(change.range.from..change.range.to)
            .ok_or_else(|| TexError::Live("invalid UTF-8 edit range".into()))?;
        let shared = common_prefix(old, &change.insert);
        let start = change.range.from + shared;
        let delta = &change.insert[shared..];
        text.replace_range(start..change.range.to, delta);
        let fence = paragraph(&text, cursor.unwrap_or(start))?;
        let cmd = if known {
            json!([
                "change",
                path,
                start,
                change.range.to - start,
                delta,
                visible,
                fence
            ])
        } else {
            open_command(path, &text, visible, Some(fence))
        };
        self.commands.push(cmd);
        self.cursor = Some((path.clone(), fence));
        self.texts.insert(path.clone(), text);
        Ok(())
    }

    pub(super) fn external(
        &mut self,
        project: &Project,
        opened: &BTreeSet<String>,
        path: &str,
        text: String,
        visible: usize,
    ) -> Result<(), TexError> {
        let before = match project.text(path) {
            Ok(before) => before,
            Err(TexError::Io(e)) if e.kind() == std::io::ErrorKind::NotFound => {
                self.commands
                    .push(open_command(path, &text, visible, Some(0)));
                self.cursor = Some((path.into(), 0));
                self.texts.insert(path.into(), text);
                return Ok(());
            }
            Err(e) => return Err(e),
        };
        let from = common_prefix(&before, &text);
        let suffix = before[from..]
            .chars()
            .rev()
            .zip(text[from..].chars().rev())
            .take_while(|(a, b)| a == b)
            .map(|(c, _)| c.len_utf8())
            .sum::<usize>();
        let change = FileChange {
            path: path.into(),
            range: leaf_core::TextRange {
                from,
                to: before.len() - suffix,
            },
            insert: text[from..text.len() - suffix].into(),
        };
        self.edit(project, opened, &change, visible, None)
    }
}

fn common_prefix(a: &str, b: &str) -> usize {
    a.chars()
        .zip(b.chars())
        .take_while(|(a, b)| a == b)
        .map(|(c, _)| c.len_utf8())
        .sum()
}

pub(super) fn open_command(path: &str, text: &str, visible: usize, fence: Option<usize>) -> Value {
    let position = fence.map_or_else(|| json!(-1), |value| json!(value));
    json!([
        "open-base64",
        path,
        STANDARD.encode(text),
        visible,
        position
    ])
}
