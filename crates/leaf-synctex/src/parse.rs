use super::{Index, Point, Row};
use leaf_core::geometry::Rect;
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};
#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("invalid or incomplete SyncTeX stream")]
    Format,
    #[error(transparent)]
    Io(#[from] std::io::Error),
}
struct Scale {
    unit: f64,
    mag: f64,
    x: f64,
    y: f64,
}
fn number<T: std::str::FromStr>(s: &str) -> Result<T, Error> {
    s.parse().map_err(|_| Error::Format)
}
impl Default for Scale {
    fn default() -> Self {
        Self {
            unit: 1.,
            mag: 1000.,
            x: 0.,
            y: 0.,
        }
    }
}
impl Scale {
    fn metadata(&mut self, line: &str) -> Result<(), Error> {
        let Some((key, value)) = line.split_once(':') else {
            return Ok(());
        };
        match key {
            "Magnification" => self.mag = number(value)?,
            "Unit" => self.unit = number(value)?,
            "X Offset" => self.x = number(value)?,
            "Y Offset" => self.y = number(value)?,
            _ => {}
        }
        Ok(())
    }
    fn length(&self, n: f64) -> f64 {
        n * self.unit * self.mag / 1000. * 72. / (72.27 * 65536.)
    }
    fn point(&self, x: f64, y: f64) -> (f64, f64) {
        (self.length(x + self.x), self.length(y + self.y))
    }
}
struct Sheet {
    keep: bool,
    number: usize,
    rows: Vec<Row>,
    stack: Vec<Option<usize>>,
    shipout: Option<(u32, usize)>,
    last_y: f64,
}
impl Sheet {
    fn new(number: usize, keep: bool) -> Self {
        Self {
            number,
            keep,
            rows: vec![],
            stack: vec![],
            shipout: None,
            last_y: 0.,
        }
    }
    fn close(self, number: &str, sheets: &mut BTreeMap<usize, Vec<Row>>) -> Result<(), Error> {
        if number.parse::<usize>().ok() != Some(self.number)
            || !self.stack.is_empty()
            || sheets.contains_key(&self.number)
        {
            return Err(Error::Format);
        }
        if self.keep {
            sheets.insert(self.number, self.rows);
        }
        Ok(())
    }
    fn record(&mut self, s: &str, scale: &Scale) -> Result<(), Error> {
        let (kind, body) = s.split_at(1);
        match kind {
            ")" | "]" => {
                self.stack.pop();
                return Ok(());
            }
            "[" | "(" | "h" | "v" | "r" | "x" | "k" | "g" | "$" => {}
            _ => return Ok(()),
        }
        let mut fields = body.split(':');
        let mut src = fields.next().ok_or(Error::Format)?.split(',');
        let tag = number(src.next().ok_or(Error::Format)?)?;
        let line = number(src.next().ok_or(Error::Format)?)?;
        let (x, y) = fields
            .next()
            .and_then(|v| v.split_once(','))
            .ok_or(Error::Format)?;
        if y != "=" {
            self.last_y = number(y)?;
        }
        let (x, y) = scale.point(number(x)?, self.last_y);
        let p = Point {
            x,
            tag,
            line,
            rule: kind == "r",
        };
        if kind == "[" {
            self.vertical(p, fields.next().unwrap_or(""), scale)?;
        } else if matches!(kind, "(" | "h" | "v" | "r") {
            self.box_record(kind, fields.next().unwrap_or(""), scale, p, y)?;
        } else if let Some(Some(i)) = self.stack.last() {
            self.rows[*i].points.push(p);
        }
        Ok(())
    }
    fn vertical(&mut self, p: Point, dims: &str, scale: &Scale) -> Result<(), Error> {
        if self.stack.is_empty() {
            self.shipout = Some((p.tag, p.line));
        }
        // Whole columns fill their parent. An inline accent in a formula does not.
        if let Some(Some(i)) = self.stack.last() {
            let width = scale.length(number(dims.split(',').next().ok_or(Error::Format)?)?);
            let column = width >= self.rows[*i].rect.width;
            for &i in self.stack.iter().rev().map_while(Option::as_ref) {
                self.rows[i].wraps_vertical = true;
                self.rows[i].layout_only |= column;
            }
        }
        self.stack.push(None);
        Ok(())
    }
    fn add_row(&mut self, rect: Rect, p: Point) -> usize {
        let source = (p.tag, p.line);
        let mut layout_only = p.rule
            || (self.shipout == Some(source)
                && self.stack.iter().flatten().any(|&i| {
                    let ancestor = &self.rows[i];
                    ancestor.layout_only
                        && (ancestor.fallback.tag, ancestor.fallback.line) == source
                        && (ancestor.rect.y - rect.y).abs() < ancestor.rect.height
                        && ancestor.rect.height <= rect.height * 2.
                }));
        if let Some(Some(i)) = self.stack.last() {
            let outer = &mut self.rows[*i];
            // Page headers and footers repeat the shipout box and its source.
            if self.shipout == Some(source) && outer.rect == rect {
                layout_only = true;
                outer.layout_only = true;
            }
            // Centering glue around a float can carry the caption's line.
            if source != (outer.fallback.tag, outer.fallback.line)
                && rect.height >= outer.rect.height
                && rect.width >= outer.rect.width / 2.
            {
                outer.layout_only = true;
            }
        }
        self.rows.push(Row {
            rect,
            points: vec![],
            fallback: p,
            wraps_vertical: false,
            layout_only,
            overhang: 0.,
        });
        self.rows.len() - 1
    }
    fn box_record(
        &mut self,
        kind: &str,
        dims: &str,
        scale: &Scale,
        point: Point,
        y: f64,
    ) -> Result<(), Error> {
        let mut dims = dims.split(',');
        let width = scale.length(number(dims.next().ok_or(Error::Format)?)?);
        let height = scale.length(number(dims.next().unwrap_or("0"))?);
        let depth = scale.length(number(dims.next().unwrap_or("0"))?);
        let mut rect = Rect {
            x: point.x + width.min(0.),
            y: y - height,
            width: width.abs(),
            height: height + depth,
        };
        // graphicx nests the unscaled image below zero-width boxes at the
        // display box's origin. Only the outer dimensions are on the page.
        if kind == "("
            && rect.valid()
            && let Some(i) = self.stack.iter().rev().flatten().next()
        {
            let parent = &self.rows[*i];
            let outer = parent.rect;
            if (parent.fallback.tag, parent.fallback.line) == (point.tag, point.line)
                && (outer.x - rect.x).abs() < 0.01
                && (outer.y + outer.height - rect.y - rect.height).abs() < 0.01
                && rect.width > outer.width
                && rect.height > outer.height
                && (rect.width * outer.height / rect.height - outer.width).abs() < 0.1
            {
                rect = outer;
            }
        }
        let index = rect.valid().then(|| self.add_row(rect, point));
        if kind == "(" {
            self.stack.push(index);
        } else if let Some(Some(i)) = self.stack.last() {
            let row = &mut self.rows[*i];
            // TeX backs up after hanging punctuation at the right margin.
            if kind == "r" && width < 0. && (point.x - row.rect.x - row.rect.width).abs() < 0.01 {
                row.overhang = (-width).min(row.rect.height).min(10.);
            }
            row.points.push(point);
        }
        Ok(())
    }
}
pub(super) fn input(
    s: &str,
    root: &Path,
    paths: &BTreeSet<String>,
    files: &mut BTreeMap<u32, String>,
) -> Result<(), Error> {
    let (tag, file) = s.split_once(':').ok_or(Error::Format)?;
    let tag: u32 = number(tag)?;
    #[cfg(windows)]
    let file = file.strip_prefix(r"\\?\").unwrap_or(file);
    #[cfg(windows)]
    let root = root
        .to_str()
        .and_then(|s| s.strip_prefix(r"\\?\"))
        .map_or(root, Path::new);
    let path = Path::new(file);
    let logical = path.strip_prefix(root).unwrap_or(path);
    let clean = logical
        .strip_prefix(".")
        .unwrap_or(logical)
        .to_string_lossy();
    #[cfg(windows)]
    let clean: std::borrow::Cow<'_, str> = clean.replace('\\', "/").into();
    if paths.contains(clean.as_ref()) {
        files.insert(tag, clean.into_owned());
    } else if tag == 1
        && path.file_name() == Some("main.tex".as_ref())
        && paths.contains("main.tex")
    {
        files.insert(tag, "main.tex".into());
    }
    Ok(())
}
pub fn parse(
    text: &str,
    root: &Path,
    paths: &BTreeSet<String>,
    selected: impl Fn(usize) -> bool,
) -> Result<Index, Error> {
    if text.lines().next() != Some("SyncTeX Version:1") {
        return Err(Error::Format);
    }
    let mut files = BTreeMap::new();
    let mut generated = BTreeMap::new();
    let mut main = None;
    let mut sheets = BTreeMap::new();
    let mut closed = false;
    let mut sheet: Option<Sheet> = None;
    let mut scale = Scale::default();
    for l in text.lines().filter(|l| !l.is_empty()) {
        if let Some(s) = l.strip_prefix("Input:") {
            input(s, root, paths, &mut files)?;
            if let Some((tag, file)) = s.split_once(':') {
                let file = Path::new(file);
                if tag == "1" && file.ends_with("main.tex") {
                    main = file.parent();
                } else if file.parent() == main
                    && let Some(name @ ("main.abs" | "main.bbl")) =
                        file.file_name().and_then(|n| n.to_str())
                {
                    generated.insert(number(tag)?, name.to_owned());
                }
            }
        } else if let Some(p) = l.strip_prefix('{') {
            if sheet.is_some() {
                return Err(Error::Format);
            }
            let number = number(p)?;
            sheet = Some(Sheet::new(number, selected(number)));
        } else if let Some(p) = l.strip_prefix('}') {
            closed = true;
            sheet.take().ok_or(Error::Format)?.close(p, &mut sheets)?;
        } else if let Some(s) = sheet.as_mut() {
            if s.keep && l.is_ascii() {
                s.record(l, &scale)?;
            }
        } else {
            scale.metadata(l)?;
        }
    }
    if sheet.is_some() || !closed {
        return Err(Error::Format);
    }
    Ok(Index::build(files, sheets, generated))
}
