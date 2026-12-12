//! Page-local Unicode and glyph bounds exported by `MuPDF`, in display-page points.
use super::LocationError;
use crate::{CancelToken, command};
use leaf_core::geometry::Rect;
use serde::Deserialize;
use std::path::Path;
#[derive(Deserialize)]
struct Document {
    page: Page,
}
#[derive(Deserialize)]
struct Page {
    #[serde(rename = "@width")]
    width: f64,
    #[serde(rename = "@height")]
    height: f64,
    #[serde(default)]
    block: Vec<Block>,
}
#[derive(Deserialize)]
struct Block {
    #[serde(default)]
    line: Vec<Line>,
}
#[derive(Deserialize)]
struct Line {
    #[serde(default)]
    font: Vec<Font>,
}
#[derive(Deserialize)]
struct Font {
    #[serde(rename = "char", default)]
    chars: Vec<Char>,
}
#[derive(Deserialize)]
struct Char {
    #[serde(rename = "@quad")]
    quad: String,
    #[serde(rename = "@c")]
    value: String,
}
struct Glyph {
    value: String,
    x: f64,
    y: f64,
    top: f64,
    bottom: f64,
}
impl Glyph {
    fn inside(&self, area: Rect) -> bool {
        let height = (self.bottom - self.top).min(area.height);
        let overlap = self.bottom.min(area.y + area.height) - self.top.max(area.y);
        area.contains(self.x, self.y) && overlap >= height * (2. / 3.)
    }
}
pub struct PageText {
    pub width: f64,
    pub height: f64,
    lines: Vec<Vec<Glyph>>,
}
impl PageText {
    /// Read a single page. `MuPDF` applies the crop box and page rotation.
    /// # Errors
    /// Returns rendering, XML or invalid-coordinate errors.
    pub fn load(pdf: &Path, page: usize, cancel: &CancelToken) -> Result<Self, LocationError> {
        let dir = tempfile::tempdir()?;
        let xml = dir.path().join("page.xml");
        let file = pdf.canonicalize()?;
        let path = file.to_str().ok_or(LocationError::Geometry)?;
        let target = xml.to_str().ok_or(LocationError::Geometry)?;
        command::run(
            "mutool",
            &[
                "draw",
                "-q",
                "-F",
                "stext",
                "-o",
                target,
                path,
                &page.to_string(),
            ],
            Path::new("."),
            cancel,
        )?;
        let doc: Document =
            quick_xml::de::from_reader(std::io::BufReader::new(std::fs::File::open(xml)?))?;
        Self::from_document(doc)
    }
    fn from_document(doc: Document) -> Result<Self, LocationError> {
        let lines = doc
            .page
            .block
            .into_iter()
            .flat_map(|b| b.line)
            .map(|l| {
                l.font
                    .into_iter()
                    .flat_map(|f| f.chars)
                    .map(glyph)
                    .collect()
            })
            .collect::<Result<_, _>>()?;
        Ok(Self {
            width: doc.page.width,
            height: doc.page.height,
            lines,
        })
    }
    pub(super) fn selected_lines(&self, area: Rect) -> Vec<(String, f64, f64)> {
        self.lines
            .iter()
            .filter_map(|line| {
                let glyphs: Vec<_> = line.iter().filter(|g| g.inside(area)).collect();
                let center = glyphs.get(glyphs.len() / 2)?;
                let text = glyphs.iter().map(|g| g.value.as_str()).collect::<String>();
                (!text.trim().is_empty()).then_some((text, center.x, center.y))
            })
            .collect()
    }
    #[must_use]
    pub fn extract(&self, area: Rect) -> String {
        self.selected_lines(area)
            .into_iter()
            .map(|(text, _, _)| text)
            .collect::<Vec<_>>()
            .join("\n")
    }
    #[must_use]
    pub fn inside(&self, area: Rect) -> bool {
        area.valid()
            && area.x >= 0.
            && area.y >= 0.
            && area.x + area.width <= self.width + 1.
            && area.y + area.height <= self.height + 1.
    }
}
fn glyph(g: Char) -> Result<Glyph, LocationError> {
    let q: Vec<f64> = g
        .quad
        .split_ascii_whitespace()
        .map(str::parse)
        .collect::<Result<_, _>>()
        .map_err(|_| LocationError::Geometry)?;
    if q.len() != 8 {
        return Err(LocationError::Geometry);
    }
    Ok(Glyph {
        value: g.value,
        top: q[1].min(q[3]).min(q[5]).min(q[7]),
        bottom: q[1].max(q[3]).max(q[5]).max(q[7]),
        x: (q[0] + q[2] + q[4] + q[6]) / 4.,
        y: (q[1] + q[3] + q[5] + q[7]) / 4.,
    })
}
