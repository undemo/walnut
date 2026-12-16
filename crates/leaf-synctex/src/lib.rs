//! Spatial queries over complete `SyncTeX` sheets from one typesetting run.
#![forbid(unsafe_code)]
mod focus;
mod highlight;
mod parse;
mod transform;
use flate2::read::GzDecoder;
use leaf_core::geometry::Rect;
pub use parse::Error;
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::Read,
    path::Path,
};
pub use transform::Transform;

#[derive(Clone, Debug, Ord, PartialOrd, Eq, PartialEq, Serialize)]
pub struct Source {
    pub path: String,
    pub line: usize,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Hit {
    pub page: usize,
    pub rect: Rect,
}
#[derive(Clone, Copy, Debug)]
struct Point {
    x: f64,
    tag: u32,
    line: usize,
    rule: bool,
}
struct Row {
    rect: Rect,
    points: Vec<Point>,
    fallback: Point,
    wraps_vertical: bool,
    layout_only: bool,
    overhang: f64,
}

pub struct Index {
    files: BTreeMap<u32, String>,
    generated: BTreeMap<u32, String>,
    sheets: BTreeMap<usize, Vec<Row>>,
    transforms: BTreeMap<usize, Transform>,
    forward: BTreeMap<String, BTreeMap<usize, Vec<Hit>>>,
}
impl Index {
    /// Parse gzip or plain records and discard paths outside the project inventory.
    /// # Errors
    /// Returns invalid input, incomplete sheets or decompression failures.
    pub fn read(data: &[u8], root: &Path, paths: &BTreeSet<String>) -> Result<Self, Error> {
        if data.starts_with(&[0x1f, 0x8b]) {
            let mut decoded = String::new();
            GzDecoder::new(data).read_to_string(&mut decoded)?;
            parse::parse(&decoded, root, paths, |_| true)
        } else {
            Self::read_plain(data, root, paths, None)
        }
    }
    /// Build a live index from uncompressed records. A point query only needs its sheet.
    /// # Errors
    /// Returns malformed input or unclosed sheet errors.
    pub fn read_plain(
        data: &[u8],
        root: &Path,
        paths: &BTreeSet<String>,
        sheet: Option<usize>,
    ) -> Result<Self, Error> {
        let index = parse::parse(
            std::str::from_utf8(data).map_err(|_| Error::Format)?,
            root,
            paths,
            |p| sheet.is_none_or(|page| p == page),
        )?;
        if sheet.is_some_and(|page| !index.has_page(page)) {
            return Err(Error::Format);
        }
        Ok(index)
    }
    /// Build geometry only for sheets mentioning one of the requested source lines.
    /// # Errors
    /// Returns invalid records or unclosed sheets.
    pub fn read_lines(
        data: &[u8],
        root: &Path,
        path: &str,
        lines: &BTreeSet<usize>,
    ) -> Result<Self, Error> {
        focus::lines(
            std::str::from_utf8(data).map_err(|_| Error::Format)?,
            root,
            path,
            lines,
        )
    }
    fn build(
        files: BTreeMap<u32, String>,
        sheets: BTreeMap<usize, Vec<Row>>,
        generated: BTreeMap<u32, String>,
    ) -> Self {
        let mut forward: BTreeMap<String, BTreeMap<usize, Vec<Hit>>> = BTreeMap::new();
        for (&page, rows) in &sheets {
            for row in rows {
                let mut seen = BTreeSet::new();
                for p in row.locations() {
                    if let Some(path) = files.get(&p.tag)
                        && seen.insert((path, p.line))
                    {
                        let lines = forward.entry(path.clone()).or_default();
                        let hits = lines.entry(p.line).or_default();
                        let h = Hit {
                            page,
                            rect: row.rect,
                        };
                        if hits.last() != Some(&h) {
                            hits.push(h);
                        }
                    }
                }
            }
        }
        Self {
            files,
            generated,
            sheets,
            transforms: BTreeMap::new(),
            forward,
        }
    }
    pub fn set_transform(&mut self, page: usize, transform: Transform) {
        self.transforms.insert(page, transform);
    }
    #[must_use]
    pub fn has_page(&self, page: usize) -> bool {
        self.sheets.contains_key(&page)
    }
    /// All source rows on this sheet, including graphics without text glyphs.
    #[must_use]
    pub fn page_lines(&self, page: usize) -> BTreeMap<&str, BTreeSet<usize>> {
        let mut lines = BTreeMap::new();
        for row in self.sheets.get(&page).into_iter().flatten() {
            for mark in row.locations() {
                if let Some(path) = self.files.get(&mark.tag) {
                    lines
                        .entry(path.as_str())
                        .or_insert_with(BTreeSet::new)
                        .insert(mark.line);
                }
            }
        }
        lines
    }
    /// Layout boxes owned by the source line itself, including boxes containing child marks.
    pub fn enclosures(&self, page: usize, path: &str, line: usize) -> impl Iterator<Item = Rect> {
        self.sheets
            .get(&page)
            .into_iter()
            .flatten()
            .filter(move |row| {
                row.fallback.line == line
                    && self.files.get(&row.fallback.tag).is_some_and(|p| p == path)
            })
            .map(move |row| {
                self.transforms
                    .get(&page)
                    .map_or(row.rect, |t| t.rect(row.rect))
            })
    }
    /// All row boxes for this exact source line, including repeated inputs.
    #[must_use]
    pub fn forward(&self, path: &str, line: usize) -> Vec<Hit> {
        let mut hits = self
            .forward
            .get(path)
            .and_then(|m| m.get(&line))
            .cloned()
            .unwrap_or_default();
        for hit in &mut hits {
            if let Some(t) = self.transforms.get(&hit.page) {
                hit.rect = t.rect(hit.rect);
            }
        }
        hits
    }
    /// Resolve a click to the nearest text row, excluding column containers.
    #[must_use]
    pub fn backward(&self, page: usize, x: f64, y: f64) -> Option<Source> {
        self.lookup(page, x, y, Row::click_distance)
    }
    /// Resolve a selection sample only inside its actual `SyncTeX` box.
    #[must_use]
    pub fn enclosed(&self, page: usize, x: f64, y: f64) -> Option<Source> {
        self.lookup(page, x, y, |r, x, y| r.rect.contains(x, y).then_some(0.))
    }
    fn lookup(
        &self,
        page: usize,
        x: f64,
        y: f64,
        distance: impl Fn(&Row, f64, f64) -> Option<f64>,
    ) -> Option<Source> {
        let (x, y) = self
            .transforms
            .get(&page)
            .map_or((x, y), |t| t.inverse(x, y));
        let (_, _, _, p) = self
            .sheets
            .get(&page)?
            .iter()
            .filter_map(|r| {
                let d = distance(r, x, y)?;
                let p = r
                    .locations()
                    .filter(|p| self.files.contains_key(&p.tag))
                    .min_by(|a, b| (a.x - x).abs().total_cmp(&(b.x - x).abs()))?;
                Some((d, r.rect.width * r.rect.height, (p.x - x).abs(), p))
            })
            .min_by(|a, b| {
                a.0.total_cmp(&b.0)
                    .then(a.1.total_cmp(&b.1))
                    .then(a.2.total_cmp(&b.2))
            })?;
        Some(Source {
            path: self.files.get(&p.tag)?.clone(),
            line: p.line,
        })
    }
    /// Sample cell centers, avoiding adjacent text exactly on a drag boundary.
    #[must_use]
    pub fn samples(&self, page: usize, r: Rect) -> BTreeMap<Source, usize> {
        let mut votes = BTreeMap::new();
        if r.valid() {
            for col in 0..7 {
                for row in 0..7 {
                    if let Some(s) = self.enclosed(
                        page,
                        r.x + r.width * (f64::from(col) + 0.5) / 7.,
                        r.y + r.height * (f64::from(row) + 0.5) / 7.,
                    ) {
                        *votes.entry(s).or_default() += 1;
                    }
                }
            }
        }
        votes
    }
}
impl Row {
    fn click_distance(&self, x: f64, y: f64) -> Option<f64> {
        if self.wraps_vertical {
            return None;
        }
        let r = self.rect;
        let right = r.x + r.width;
        let dx = (r.x - x).max(x - right).max(0.);
        let dy = (r.y - y).max(y - (r.y + r.height)).max(0.);
        // Half the normal interline gap is at most 0.38 box heights in both
        // samples. Cap the reach so large objects cannot bridge paragraph gaps.
        let vertical = (0.4 * r.height).min(5.);
        // Leave the middle of a column gutter clear. Only explicit hanging
        // punctuation may extend the right edge beyond the usual tolerance.
        let horizontal = (0.5 * r.height).min(3.5);
        if dy > vertical || x < r.x - horizontal || x > right + horizontal.max(self.overhang) {
            return None;
        }
        Some(dx * dx + dy * dy)
    }

    fn locations(&self) -> impl Iterator<Item = &Point> {
        self.points
            .iter()
            .chain(self.points.is_empty().then_some(&self.fallback))
    }
}
