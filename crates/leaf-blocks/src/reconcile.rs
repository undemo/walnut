use super::Entry;
use leaf_core::TextRange;
use std::collections::{BTreeMap, BTreeSet};
#[derive(Clone, Copy, Debug)]
pub struct Edit {
    pub old: TextRange,
    pub new_len: usize,
}
fn shift(pos: usize, e: Edit) -> usize {
    pos - e.old.to + e.old.from + e.new_len
}
fn project(mut r: TextRange, edits: &[Edit]) -> TextRange {
    for &e in edits {
        let lo = if r.from >= e.old.to {
            shift(r.from, e)
        } else {
            r.from.min(e.old.from)
        };
        let hi = if r.to <= e.old.from {
            r.to
        } else if r.to >= e.old.to {
            shift(r.to, e)
        } else {
            e.old.from + e.new_len
        };
        r = TextRange {
            from: lo,
            to: hi.max(lo),
        };
    }
    r
}
fn unique_hashes(items: &[Entry]) -> BTreeMap<(&str, &str), Option<usize>> {
    let mut m = BTreeMap::new();
    for (i, e) in items.iter().enumerate() {
        m.entry((e.block.path.as_str(), e.block.hash.as_str()))
            .and_modify(|v| *v = None)
            .or_insert(Some(i));
    }
    m
}
fn compatible(a: &Entry, b: &Entry) -> bool {
    a.block.kind == b.block.kind && a.block.path == b.block.path
}
fn cold_candidate(
    old: &[Entry],
    new: &Entry,
    used: &BTreeSet<usize>,
    previous: Option<usize>,
) -> Option<usize> {
    let mut best = 0.65;
    let mut result = None;
    for (i, c) in old
        .iter()
        .enumerate()
        .filter(|(i, c)| !used.contains(i) && compatible(c, new))
    {
        let mut score = strsim::sorensen_dice(&c.text, &new.text);
        if new.block.parent.is_some() && c.block.parent == new.block.parent {
            score += 0.10;
        }
        if previous == i.checked_sub(1) && previous.is_some() {
            score += 0.08;
        }
        if (score - best).abs() < 0.000_001 {
            result = None;
        } else if score > best {
            best = score;
            result = Some(i);
        }
    }
    result
}
fn overlap_candidate(
    old: &[Entry],
    ranges: &[TextRange],
    entry: &Entry,
    used: &BTreeSet<usize>,
) -> Option<usize> {
    let nr = entry.block.range;
    old.iter()
        .enumerate()
        .filter(|(i, o)| !used.contains(i) && compatible(o, entry))
        .filter(|(i, _)| ranges[*i].from < nr.to && nr.from < ranges[*i].to)
        .max_by_key(|(i, o)| (o.block.range.to - o.block.range.from, std::cmp::Reverse(*i)))
        .map(|(i, _)| i)
}
/// Match new candidates to old identities. Each edit uses the preceding edit's coordinates.
#[must_use]
pub fn reconcile(old: &[Entry], mut new: Vec<Entry>, edits: Option<&[Edit]>) -> Vec<Entry> {
    let (assignments, mut used) = known_identities(old, &new);
    let ranges: Vec<_> = old
        .iter()
        .map(|entry| project(entry.block.range, edits.unwrap_or_default()))
        .collect();
    let mut previous = None;
    let mut parents: Vec<(u8, String)> = Vec::new();
    for (j, e) in new.iter_mut().enumerate() {
        if e.level > 0 {
            while parents.last().is_some_and(|p| p.0 >= e.level) {
                parents.pop();
            }
        }
        e.block.parent = parents.last().map(|p| p.1.clone());
        let i = assignments[j].or_else(|| match edits {
            Some(_) => overlap_candidate(old, &ranges, e, &used),
            None => cold_candidate(old, e, &used, previous),
        });
        if let Some(i) = i {
            e.block.id.clone_from(&old[i].block.id);
            used.insert(i);
        }
        if e.level > 0 {
            parents.push((e.level, e.block.id.clone()));
        }
        previous = i;
    }
    new
}
fn known_identities(old: &[Entry], new: &[Entry]) -> (Vec<Option<usize>>, BTreeSet<usize>) {
    let old_hash = unique_hashes(old);
    let new_hash = unique_hashes(new);
    let mut assignments = vec![None; new.len()];
    let mut used = BTreeSet::new();
    for (key, j) in new_hash {
        if let (Some(j), Some(Some(i))) = (j, old_hash.get(&key))
            && compatible(&old[*i], &new[j])
        {
            assignments[j] = Some(*i);
            used.insert(*i);
        }
    }
    (assignments, used)
}
