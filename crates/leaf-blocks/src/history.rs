//! Historical block pairing. Ranges refer to the supplied logical source.
use crate::{Document, Entry, Error};
use leaf_core::block::Block;
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Change {
    Added,
    Deleted,
    Modified,
}

#[derive(Debug)]
pub struct Side {
    pub block: Block,
    pub text: String,
}

#[derive(Debug)]
pub struct Difference {
    pub change: Change,
    pub before: Option<Side>,
    pub after: Option<Side>,
    pub moved: bool,
    pub restore_id: Option<String>,
}

/// An absent catalog permits cold reconciliation against the other side.
#[derive(Clone, Copy)]
pub struct Version<'a> {
    pub source: &'a str,
    pub entries: Option<&'a [Entry]>,
}

fn sides(doc: &Document, catalog: Option<&[Entry]>) -> Vec<Side> {
    // Exact catalog order distinguishes repeated paragraphs without guessing by hash.
    let entries = catalog
        .filter(|entries| {
            entries.len() == doc.entries().len()
                && entries.iter().zip(doc.entries()).all(|(a, b)| {
                    a.block.path == b.block.path
                        && a.block.kind == b.block.kind
                        && a.block.range == b.block.range
                        && a.block.hash == b.block.hash
                })
        })
        .unwrap_or(doc.entries());
    entries
        .iter()
        .map(|e| Side {
            block: e.block.clone(),
            text: doc.source()[e.block.range.from..e.block.range.to].to_owned(),
        })
        .collect()
}

fn unique(items: &[Side], key: fn(&Side) -> &str) -> BTreeMap<&str, Option<usize>> {
    let mut result = BTreeMap::new();
    for (i, item) in items.iter().enumerate() {
        result
            .entry(key(item))
            .and_modify(|v| *v = None)
            .or_insert(Some(i));
    }
    result
}

fn pairs(old: &[Side], new: &[Side]) -> Vec<Option<usize>> {
    let mut pairs = vec![None; new.len()];
    let mut used = vec![false; old.len()];
    for key in [id as fn(&Side) -> &str, hash] {
        let old_keys = unique(old, key);
        for (k, j) in unique(new, key) {
            if let (Some(Some(i)), Some(j)) = (old_keys.get(k), j)
                && !used[*i]
                && pairs[j].is_none()
                && old[*i].block.kind == new[j].block.kind
            {
                pairs[j] = Some(*i);
                used[*i] = true;
            }
        }
    }
    pairs
}

fn id(s: &Side) -> &str {
    &s.block.id
}
fn hash(s: &Side) -> &str {
    &s.block.hash
}

/// Unmoved pairs form a longest increasing subsequence of old positions.
fn movements(pairs: &[Option<usize>]) -> Vec<bool> {
    let mut tails: Vec<usize> = Vec::new();
    let mut prev = vec![None; pairs.len()];
    let mut moved = vec![false; pairs.len()];
    for (j, p) in pairs.iter().enumerate().filter(|(_, p)| p.is_some()) {
        let k = tails.partition_point(|i| pairs[*i] < *p);
        if k > 0 {
            prev[j] = Some(tails[k - 1]);
        }
        if k == tails.len() {
            tails.push(j);
        } else {
            tails[k] = j;
        }
        moved[j] = true;
    }
    let mut end = tails.last().copied();
    while let Some(j) = end {
        moved[j] = false;
        end = prev[j];
    }
    moved
}

/// Compare two versions of one source file, preserving raw edits erased by normalization.
///
/// # Errors
/// Returns syntax tree construction errors.
pub fn compare(
    path: &str,
    before: Version<'_>,
    after: Version<'_>,
) -> Result<Vec<Difference>, Error> {
    let base = Document::open(
        path,
        before.source.into(),
        before.entries.or(after.entries).unwrap_or_default(),
    )?;
    let target = Document::open(
        path,
        after.source.into(),
        after.entries.unwrap_or(base.entries()),
    )?;
    let new = sides(&target, after.entries);
    let old = sides(&base, before.entries);
    let mut diff = differences(old, new);
    if let (Some(a), Some(b)) = (before.entries, after.entries) {
        for d in &mut diff {
            d.restore_id = restorable(d, a, b);
        }
    }
    Ok(diff)
}

fn differences(old: Vec<Side>, new: Vec<Side>) -> Vec<Difference> {
    let pairs = pairs(&old, &new);
    let moved = movements(&pairs);
    let mut old: Vec<_> = old.into_iter().map(Some).collect();
    let mut result = Vec::new();
    for ((side, i), moved) in new.into_iter().zip(pairs).zip(moved) {
        let before = i.and_then(|i| old[i].take());
        if !moved && before.as_ref().is_some_and(|b| b.text == side.text) {
            continue;
        }
        result.push(Difference {
            restore_id: None,
            change: if before.is_some() {
                Change::Modified
            } else {
                Change::Added
            },
            before,
            after: Some(side),
            moved,
        });
    }
    result.extend(old.into_iter().flatten().map(|b| Difference {
        restore_id: None,
        change: Change::Deleted,
        before: Some(b),
        after: None,
        moved: false,
    }));
    result
}

fn restorable(diff: &Difference, old: &[Entry], current: &[Entry]) -> Option<String> {
    let after = diff.after.as_ref()?;
    let id = &after.block.id;
    let matches = |entries: &[Entry]| entries.iter().filter(|e| e.block.id == *id).count();
    if matches(current) != 1 {
        return None;
    }
    match &diff.before {
        Some(side) if side.block.id == *id && side.text != after.text && matches(old) == 1 => {
            Some(id.clone())
        }
        None if matches(old) == 0 => Some(id.clone()),
        _ => None,
    }
}

/// Apply one unambiguous, stable block edit to logical source text.
#[must_use]
pub fn restore(source: &str, diff: &[Difference], id: &str) -> Option<String> {
    let mut candidates = diff.iter().filter(|d| d.restore_id.as_deref() == Some(id));
    let d = candidates.next()?;
    if candidates.next().is_some() {
        return None;
    }
    let current = d.after.as_ref()?;
    let range = current.block.range;
    if source.get(range.from..range.to)? != current.text {
        return None;
    }
    let mut text = source.to_owned();
    text.replace_range(
        range.from..range.to,
        d.before.as_ref().map_or("", |s| &s.text),
    );
    Some(text)
}
