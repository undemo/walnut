use crate::{Error, History, Result, Source, commit::Metadata, scan::managed, tree::Files};
use gix::{ObjectId, bstr::ByteSlice};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Debug, Default, PartialEq, Eq, Serialize)]
pub struct Summary {
    pub added: usize,
    pub deleted: usize,
    pub modified: usize,
}

#[derive(Debug, PartialEq, Eq)]
pub enum Kind {
    Snapshot {
        source: Source,
        head: Option<String>,
    },
    Milestone {
        name: String,
        external: bool,
    },
}

#[derive(Debug)]
pub struct Entry {
    pub id: ObjectId,
    pub parent: Option<ObjectId>,
    pub time: i64,
    pub kind: Kind,
    pub files: Summary,
}

pub struct Page {
    pub entries: Vec<Entry>,
    pub next: Option<String>,
}

#[derive(Serialize, Deserialize)]
struct Cursor {
    tips: [Option<String>; 2],
    offset: usize,
    path: Option<String>,
}

pub(crate) fn changed<'a>(from: &'a Files, to: &'a Files) -> impl Iterator<Item = &'a String> {
    from.keys()
        .chain(to.keys())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .filter(|p| managed(p) && from.get(*p) != to.get(*p))
}

pub(crate) fn visible_changes<'a>(
    from: &'a Files,
    to: &'a Files,
) -> impl Iterator<Item = &'a String> {
    // Surface translation-only revisions under their manuscript, once per file.
    changed(from, to)
        .filter_map(|path| {
            if let Some(source) = path.strip_prefix(".leaf/zh/") {
                return from
                    .get_key_value(source)
                    .or_else(|| to.get_key_value(source))
                    .map(|(key, _)| key);
            }
            (!path.starts_with(".leaf/")).then_some(path)
        })
        .collect::<BTreeSet<_>>()
        .into_iter()
}

impl History {
    // Physical parents keep recovery points reachable. The public chain skips them.
    pub(crate) fn visible(&self, mut next: Option<ObjectId>) -> Result<Option<ObjectId>> {
        while let Some(id) = next {
            let commit = self.repo.find_commit(id)?;
            let meta: Metadata = serde_json::from_slice(commit.message_raw()?)?;
            if meta.source != Source::RestoreBefore {
                break;
            }
            next = commit.parent_ids().next().map(gix::Id::detach);
        }
        Ok(next)
    }

    fn describe(&self, id: ObjectId, snapshot: bool) -> Result<Entry> {
        let c = self.repo.find_commit(id)?;
        let mut parent = c.parent_ids().next().map(gix::Id::detach);
        let (time, kind) = if snapshot {
            let meta: Metadata = serde_json::from_slice(c.message_raw()?)?;
            if meta.source != Source::RestoreBefore {
                parent = self.visible(parent)?;
            }
            (
                meta.time,
                Kind::Snapshot {
                    source: meta.source,
                    head: meta.head,
                },
            )
        } else {
            let external = !c
                .decode()?
                .extra_headers
                .iter()
                .any(|(k, v)| *k == "leaf-milestone" && v.as_ref() == "1");
            let name = c.message_raw()?.to_str_lossy().trim_end().into();
            (
                c.time()?.seconds.saturating_mul(1000),
                Kind::Milestone { name, external },
            )
        };
        Ok(Entry {
            id,
            parent,
            time,
            kind,
            files: Summary::default(),
        })
    }

    fn summarize(&self, e: &mut Entry, path: Option<&str>) -> Result<bool> {
        let before = self.commit_files(e.parent)?;
        let after = self.commit_files(Some(e.id))?;
        let mut hit = path.is_none();
        for p in visible_changes(&before, &after) {
            hit |= path == Some(p);
            if !before.contains_key(p) {
                e.files.added += 1;
            } else if !after.contains_key(p) {
                e.files.deleted += 1;
            } else {
                e.files.modified += 1;
            }
        }
        Ok(hit)
    }

    pub(crate) fn entry(&self, id: ObjectId, snapshot: bool) -> Result<Entry> {
        let mut e = self.describe(id, snapshot)?;
        self.summarize(&mut e, None)?;
        Ok(e)
    }

    fn cursor(
        chains: [Option<ObjectId>; 2],
        cursor: Option<&str>,
        path: Option<&str>,
    ) -> Result<Cursor> {
        let tips = chains.map(|id| id.map(|i| i.to_string()));
        let Some(raw) = cursor else {
            return Ok(Cursor {
                tips,
                offset: 0,
                path: path.map(String::from),
            });
        };
        let c: Cursor = serde_json::from_str(raw).map_err(|_| Error::Invalid)?;
        if c.path.as_deref() != path {
            return Err(Error::Invalid);
        }
        if c.tips != tips {
            return Err(Error::Conflict);
        }
        Ok(c)
    }

    /// Merge first-parent histories. Only the number of consumed entries is client supplied.
    /// # Errors
    /// Returns a conflict if either tip changes between pages.
    pub fn list(&self, path: Option<&str>, cursor: Option<&str>, limit: usize) -> Result<Page> {
        if !(1..=100).contains(&limit) {
            return Err(Error::Invalid);
        }
        let mut chains = [self.visible(self.tip()?)?, self.head()?];
        let mut cursor = Self::cursor(chains, cursor, path)?;
        let mut heads = [None, None];
        let mut entries = Vec::new();
        let mut skipped = 0;
        while chains.iter().any(Option::is_some) {
            for (i, head) in heads.iter_mut().enumerate() {
                if head.is_none() {
                    *head = chains[i].map(|id| self.describe(id, i == 0)).transpose()?;
                }
            }
            let i = choose(&heads);
            let mut entry = heads[i].take().ok_or(Error::Invalid)?;
            chains[i] = entry.parent;
            skipped += 1;
            if skipped <= cursor.offset || !self.summarize(&mut entry, path)? {
                continue;
            }
            if entries.len() == limit {
                cursor.offset = skipped - 1;
                return Ok(Page {
                    entries,
                    next: Some(serde_json::to_string(&cursor)?),
                });
            }
            entries.push(entry);
        }
        Ok(Page {
            entries,
            next: None,
        })
    }

    pub(crate) fn version_tree(&self, id: ObjectId) -> Result<ObjectId> {
        for mut next in [self.tip()?, self.head()?] {
            while let Some(current) = next {
                let commit = self.repo.find_commit(current)?;
                if current == id {
                    return Ok(commit.tree_id()?.detach());
                }
                next = commit.parent_ids().next().map(gix::Id::detach);
            }
        }
        Err(Error::NotFound)
    }
}

fn choose(heads: &[Option<Entry>; 2]) -> usize {
    match heads {
        [Some(a), Some(b)] if a.time / 1000 == b.time / 1000 => {
            let captured_after = matches!(
                &a.kind,
                Kind::Snapshot { head: Some(head), .. } if head == &b.id.to_string()
            );
            usize::from(!captured_after)
        }
        [Some(a), Some(b)] => usize::from(a.time < b.time),
        [Some(_), None] => 0,
        _ => 1,
    }
}
