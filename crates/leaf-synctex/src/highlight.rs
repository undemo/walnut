//! Block highlights follow shipout order, including repeated inputs and columns.
use super::{Hit, Index, Point, Row};
use leaf_core::geometry::Rect;
use std::collections::BTreeSet;

impl Index {
    /// Bound each continuous run of selected rows on one page and in one column.
    #[must_use]
    pub fn highlights(&self, path: &str, lines: &BTreeSet<usize>) -> Vec<Hit> {
        // Generated front/back matter has no editable source lines. Keep
        // these tags out of inverse search and expose only the entire group.
        let sources = if lines.is_empty() {
            &self.generated
        } else {
            &self.files
        };
        let tags: BTreeSet<_> = sources
            .iter()
            .filter_map(|(&tag, name)| (name == path).then_some(tag))
            .collect();
        let mut hits = Vec::new();
        for (&page, rows) in &self.sheets {
            let selected = rows
                .iter()
                .filter(|row| row.belongs_to(&tags, lines))
                .map(|row| row.rect);
            let transform = self.transforms.get(&page);
            hits.extend(runs(selected).into_iter().map(|rect| Hit {
                page,
                rect: transform.map_or(rect, |t| t.rect(rect)),
            }));
        }
        hits
    }
}

impl Row {
    fn belongs_to(&self, tags: &BTreeSet<u32>, lines: &BTreeSet<usize>) -> bool {
        if self.layout_only {
            return false;
        }
        // TeX stamps the box and break glue with the line that ends a
        // paragraph, often the next command. Prefer the actual content marks.
        let matches =
            |p: &Point| tags.contains(&p.tag) && (lines.is_empty() || lines.contains(&p.line));
        let mut content = self
            .points
            .iter()
            .filter(|p| !p.rule && (p.tag, p.line) != (self.fallback.tag, self.fallback.line))
            .peekable();
        if content.peek().is_some() {
            content.any(matches)
        } else {
            matches(&self.fallback)
        }
    }
}

fn runs(rows: impl Iterator<Item = Rect>) -> Vec<Rect> {
    let mut runs: Vec<Rect> = Vec::new();
    let mut previous = None;
    for row in rows {
        // Nested boxes must not change the reference height for row spacing.
        if let Some(bounds) = runs.last_mut()
            && inside(row, *bounds)
        {
            continue;
        }
        if let Some(bounds) = runs.last_mut()
            && previous.is_some_and(|last| adjacent(last, row))
        {
            *bounds = union(*bounds, row);
        } else {
            runs.push(row);
        }
        previous = Some(row);
    }
    runs
}

fn inside(a: Rect, b: Rect) -> bool {
    a.x >= b.x && a.x + a.width <= b.x + b.width && a.y >= b.y && a.y + a.height <= b.y + b.height
}

fn adjacent(a: Rect, b: Rect) -> bool {
    let overlap = (a.x + a.width).min(b.x + b.width) - a.x.max(b.x);
    let gap = a.y.max(b.y) - (a.y + a.height).min(b.y + b.height);
    overlap > 0. && gap <= a.height.min(b.height)
}

fn union(a: Rect, b: Rect) -> Rect {
    let x = a.x.min(b.x);
    let y = a.y.min(b.y);
    Rect {
        x,
        y,
        width: (a.x + a.width).max(b.x + b.width) - x,
        height: (a.y + a.height).max(b.y + b.height) - y,
    }
}
