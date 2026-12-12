//! Intersect source rows and semantic blocks before aligning the selected glyphs.
use super::PageText;
use leaf_core::{
    TextRange,
    anchor::{capture, match_pdf},
    block::{Anchor, Block, BlockKind},
    geometry::Rect,
};
use leaf_synctex::{Index, Source};
use std::collections::BTreeMap;

pub struct SourceFile<'a> {
    pub path: &'a str,
    pub text: &'a str,
    pub blocks: &'a [Block],
}

pub struct Selected {
    pub anchor: Anchor,
    pub range: TextRange,
    pub confidence: f64,
    pub kind: BlockKind,
    pub snapshot: bool,
}

struct Candidate<'a> {
    block: &'a Block,
    file: &'a str,
    votes: usize,
    area: f64,
    lines: Vec<String>,
}

const BLOCK_ONLY: f64 = 1. / 2.;

impl Candidate<'_> {
    fn illustrated(&self, raw: &str) -> bool {
        self.block.kind == BlockKind::Environment
            && raw
                .strip_prefix(r"\begin")
                .and_then(|s| s.trim_start().strip_prefix('{'))
                .and_then(|s| s.split_once('}'))
                .is_some_and(|(name, _)| leaf_core::block::illustrated(name))
    }
    fn selection(&self, index: &Index, page: usize, rect: Rect, unique: bool) -> Option<Selected> {
        let raw = self.file.get(self.block.range.from..self.block.range.to)?;
        let literal = match_pdf(raw, &self.lines.join("\n"));
        let snapshot = self.illustrated(raw);
        let structural = snapshot || self.block.kind == BlockKind::Equation;
        let aligned = literal.filter(|_| !structural).map(|(r, score)| {
            (
                TextRange {
                    from: self.block.range.from + r.from,
                    to: self.block.range.from + r.to,
                },
                score,
            )
        });
        let confidence =
            if snapshot && super::object::confirmed(index, page, rect, self.file, self.block) {
                1.
            } else if let Some((_, score)) = aligned {
                score
            } else if unique {
                BLOCK_ONLY
            } else {
                return None;
            };
        let range = aligned.map_or(self.block.range, |(r, _)| r);
        Some(Selected {
            anchor: capture(self.file, self.block, aligned.map(|(r, _)| r))?,
            range,
            kind: self.block.kind,
            snapshot,
            confidence,
        })
    }
}

fn blocks_on_line<'a>(file: &'a SourceFile<'a>, line: usize) -> impl Iterator<Item = &'a Block> {
    let bytes = file
        .text
        .split_inclusive('\n')
        .take(line.saturating_sub(1))
        .map(str::len)
        .sum();
    let end = file
        .text
        .get(bytes..)
        .and_then(|s| s.lines().next())
        .map_or(bytes, |s| bytes + s.len());
    file.blocks
        .iter()
        .filter(move |b| b.path == file.path && b.range.from < end && bytes < b.range.to)
}

fn candidates<'a>(
    index: &Index,
    page: usize,
    rect: Rect,
    votes: &BTreeMap<Source, usize>,
    files: &'a [SourceFile],
) -> Vec<Candidate<'a>> {
    let mut found = BTreeMap::new();
    for (source, count) in votes {
        let Some(file) = files.iter().find(|f| f.path == source.path) else {
            continue;
        };
        let area: f64 = index
            .forward(file.path, source.line)
            .iter()
            .filter(|h| h.page == page)
            .map(|h| h.rect.overlap(rect))
            .sum();
        for block in blocks_on_line(file, source.line) {
            let c = found.entry(&block.id).or_insert(Candidate {
                block,
                file: file.text,
                votes: 0,
                area: 0.,
                lines: Vec::new(),
            });
            c.votes += count;
            c.area += area;
        }
    }
    let mut all: Vec<_> = found.into_values().collect();
    all.sort_by(|a, b| {
        b.votes
            .cmp(&a.votes)
            .then(b.area.total_cmp(&a.area))
            .then(a.block.range.from.cmp(&b.block.range.from))
    });
    all
}

fn line_owner(candidates: &[Candidate], line: &str) -> Option<usize> {
    candidates
        .iter()
        .enumerate()
        .filter_map(|(i, c)| {
            let text = c.file.get(c.block.range.from..c.block.range.to)?;
            let (_, score) = match_pdf(text, line)?;
            Some((i, score, c.block.range.to - c.block.range.from))
        })
        .max_by(|a, b| a.1.total_cmp(&b.1).then(b.2.cmp(&a.2)).then(b.0.cmp(&a.0)))
        .map(|m| m.0)
}

/// Select source quotes in page reading order. Unlocated whitespace has no anchor.
#[must_use]
pub fn select(
    index: &Index,
    page: usize,
    text: &PageText,
    rect: Rect,
    files: &[SourceFile],
) -> Vec<Selected> {
    if !text.inside(rect) {
        return Vec::new();
    }
    let mut votes = index.samples(page, rect);
    let lines = text.selected_lines(rect);
    for (_, x, y) in &lines {
        if let Some(source) = index.enclosed(page, *x, *y) {
            *votes.entry(source).or_default() += 1;
        }
    }
    let mut candidates = candidates(index, page, rect, &votes, files);
    let mut order = Vec::new();
    for (line, _, _) in lines {
        if let Some(i) = line_owner(&candidates, &line) {
            if candidates[i].lines.is_empty() {
                order.push(i);
            }
            candidates[i].lines.push(line);
        }
    }
    if order.is_empty()
        && let Some(first) = candidates.first()
        && (first.block.kind == BlockKind::Environment
            || first.block.kind == BlockKind::Equation
            || (!text.extract(rect).is_empty() && candidates.len() == 1))
    {
        order.push(0);
    }
    order
        .into_iter()
        .filter_map(|i| candidates[i].selection(index, page, rect, candidates.len() == 1))
        .collect()
}
