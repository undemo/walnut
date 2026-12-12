//! Select literal source and resolve it after offsets or block boundaries change.
use crate::{
    TextRange,
    block::{Anchor, Block},
    normalize::Mapped,
};
use alloc::{
    string::{String, ToString},
    vec,
    vec::Vec,
};

/// Capture a half-open byte range, or the whole block when the range is absent.
#[must_use]
pub fn capture(text: &str, block: &Block, range: Option<TextRange>) -> Option<Anchor> {
    let r = range.unwrap_or(block.range);
    if r.from < block.range.from || r.to > block.range.to || r.from >= r.to {
        return None;
    }
    let quote = text.get(r.from..r.to)?;
    let before: Vec<_> = text[..r.from].chars().rev().take(32).collect();
    Some(Anchor {
        path: block.path.clone(),
        block_id: block.id.clone(),
        quote: if range.is_some() {
            quote.to_string()
        } else {
            String::new()
        },
        prefix: before.into_iter().rev().collect(),
        suffix: text[r.to..].chars().take(32).collect(),
    })
}
/// Capture each nonempty intersection with the selected source.
#[must_use]
pub fn selection(text: &str, blocks: &[Block], range: TextRange) -> Vec<Anchor> {
    blocks
        .iter()
        .filter_map(|block| {
            let selected = TextRange {
                from: range.from.max(block.range.from),
                to: range.to.min(block.range.to),
            };
            capture(text, block, Some(selected))
        })
        .collect()
}
fn score(text: &str, r: TextRange, anchor: &Anchor) -> usize {
    text[..r.from]
        .chars()
        .rev()
        .filter(|c| !c.is_whitespace())
        .zip(anchor.prefix.chars().rev().filter(|c| !c.is_whitespace()))
        .take_while(|(a, b)| a == b)
        .count()
        + text[r.to..]
            .chars()
            .filter(|c| !c.is_whitespace())
            .zip(anchor.suffix.chars().filter(|c| !c.is_whitespace()))
            .take_while(|(a, b)| a == b)
            .count()
}
fn best(text: &str, anchor: &Anchor, ranges: impl Iterator<Item = TextRange>) -> Option<TextRange> {
    let mut top = None;
    let mut value = None;
    for r in ranges {
        let n = score(text, r, anchor);
        if top.is_none_or(|v| n > v) {
            top = Some(n);
            value = Some(r);
        } else if top == Some(n) {
            value = None;
        }
    }
    value
}
fn locate(text: &str, scope: TextRange, a: &Anchor) -> Option<TextRange> {
    let part = text.get(scope.from..scope.to)?;
    let original = part.match_indices(&a.quote).map(|(i, s)| TextRange {
        from: scope.from + i,
        to: scope.from + i + s.len(),
    });
    if let Some(r) = best(text, a, original) {
        return Some(r);
    }
    normalized(text, part, scope.from, a)
}
fn normalized(text: &str, part: &str, offset: usize, a: &Anchor) -> Option<TextRange> {
    let hay = Mapped::tex(part);
    let needle = Mapped::tex(&a.quote);
    if needle.chars.is_empty() {
        return None;
    }
    let original_span = needle.range(0, needle.chars.len())?;
    let prefix = &a.quote[..original_span.from];
    let suffix = &a.quote[original_span.to..];
    let matches = hay
        .chars
        .windows(needle.chars.len())
        .enumerate()
        .filter(|(_, v)| *v == needle.chars)
        .filter_map(|(i, _)| {
            let end = i + needle.chars.len();
            let mut r = hay.range(i, end)?;
            let left = i
                .checked_sub(1)
                .and_then(|j| hay.range(j, i))
                .map_or(0, |s| s.to);
            let right = hay.range(end, end + 1).map_or(part.len(), |s| s.from);
            if !prefix.is_empty()
                && let Some(pos) = part[left.min(r.from)..r.from].rfind(prefix)
            {
                r.from = left + pos;
            }
            if !suffix.is_empty()
                && let Some(pos) = part[r.to..right.max(r.to)].find(suffix)
            {
                r.to += pos + suffix.len();
            }
            Some(r)
        })
        .map(|r| TextRange {
            from: r.from + offset,
            to: r.to + offset,
        });
    best(text, a, matches)
}
fn context_agrees(
    actual: impl Iterator<Item = char>,
    expected: impl Iterator<Item = char>,
) -> bool {
    actual
        .filter(|c| !c.is_whitespace())
        .zip(expected.filter(|c| !c.is_whitespace()))
        .all(|(a, b)| a == b)
}
/// Resolve against the current text of the anchor's file.
#[must_use]
pub fn resolve(text: &str, blocks: &[Block], anchor: &Anchor) -> Option<TextRange> {
    let block = blocks
        .iter()
        .find(|b| b.id == anchor.block_id && b.path == anchor.path);
    if anchor.quote.is_empty() {
        return block.map(|b| b.range);
    }
    if let Some(hit) = block.and_then(|b| locate(text, b.range, anchor)) {
        return Some(hit);
    }
    let file = TextRange {
        from: 0,
        to: text.len(),
    };
    let found = locate(text, file, anchor)?;
    if !blocks.is_empty()
        && block.is_none_or(|original| {
            found.to <= original.range.from || found.from >= original.range.to
        })
    {
        let candidate = blocks
            .iter()
            .filter(|b| {
                b.path == anchor.path && b.range.from <= found.from && b.range.to >= found.to
            })
            .min_by_key(|b| b.range.to - b.range.from)?;
        // Inserting paragraphs can replace context beyond the candidate block's boundary.
        // Inside that block, both sides must still agree to rule out a repeated quote.
        let before = text[candidate.range.from..found.from].chars().rev();
        let after = text[found.to..candidate.range.to].chars();
        if !context_agrees(before, anchor.prefix.chars().rev())
            || !context_agrees(after, anchor.suffix.chars())
        {
            return None;
        }
    }
    Some(found)
}
/// Align PDF characters to one unique source substring, retaining original offsets.
#[must_use]
pub fn match_pdf(source: &str, pdf: &str) -> Option<(TextRange, f64)> {
    let hay = Mapped::tex(source);
    let needle = Mapped::pdf(pdf);
    let n = needle.chars.len();
    if n == 0 || hay.chars.is_empty() {
        return None;
    }
    let mut exact = hay
        .chars
        .windows(n)
        .enumerate()
        .filter(|(_, s)| *s == needle.chars);
    if let Some((i, _)) = exact.next() {
        return if exact.next().is_some() {
            None
        } else {
            Some((hay.range(i, i + n)?, 1.0))
        };
    }
    approximate(&hay, &needle.chars)
}
fn approximate(hay: &Mapped, needle: &[char]) -> Option<(TextRange, f64)> {
    let n = needle.len();
    let mut prev: Vec<_> = (0..=n).map(|j| (j, 0)).collect();
    let mut row = vec![(0, 0); n + 1];
    let mut best = n;
    let mut range = None;
    for (i, &c) in hay.chars.iter().enumerate() {
        row[0] = (0, i + 1);
        for (j, &d) in needle.iter().enumerate() {
            let sub = (prev[j].0 + usize::from(c != d), prev[j].1);
            row[j + 1] = sub
                .min((row[j].0 + 1, row[j].1))
                .min((prev[j + 1].0 + 1, prev[j + 1].1));
        }
        let (dist, start) = row[n];
        if dist < best {
            best = dist;
            range = Some((start, i + 1));
        } else if dist == best && range.is_some_and(|(s, _)| s != start) {
            range = None;
        }
        core::mem::swap(&mut row, &mut prev);
    }
    let (start, end) = range?;
    let len = u32::try_from(n.max(end - start)).ok()?;
    let confidence = 1. - f64::from(u32::try_from(best).ok()?) / f64::from(len);
    (confidence >= 0.85)
        .then(|| (hay.range(start, end), confidence))
        .and_then(|(r, c)| Some((r?, c)))
}
#[cfg(test)]
mod tests;
