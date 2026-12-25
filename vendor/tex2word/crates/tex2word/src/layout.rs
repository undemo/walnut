//! [fork] Page and type layout taken from the document's own LaTeX settings,
//! turned into the Word styles, page setup and numbering the converter writes.
//!
//! Two sources, best first:
//! 1. a *probe*: the document's real preamble compiled with a short body that
//!    writes out `\textwidth`, `\baselineskip`, every heading's font, the
//!    caption names, ... (needs a TeX engine; opt-in, `ConvertOptions::probe_layout`);
//! 2. a built-in table of the same probe run on common classes and options
//!    (`layout_data.txt`), adjusted by what the preamble says: `geometry`,
//!    line spacing, font packages, `\parindent`, caption options, names.

use std::collections::HashMap;
use std::fmt::Write as _;

/// The probe body: appended to a document's preamble (see module docs).
pub const PROBE_BODY: &str = include_str!("layout_probe.tex");
const BUILTIN: &str = include_str!("layout_data.txt");

/// A font setting (sizes in pt).
#[derive(Debug, Clone, PartialEq)]
pub struct FontSpec {
    pub size: f64,
    pub bold: bool,
    pub italic: bool,
    pub smallcaps: bool,
    pub sans: bool,
    pub mono: bool,
    pub centered: bool,
}

impl FontSpec {
    fn plain(size: f64) -> Self {
        FontSpec { size, bold: false, italic: false, smallcaps: false, sans: false, mono: false, centered: false }
    }
}

/// One heading level.
#[derive(Debug, Clone, PartialEq)]
pub struct HeadingSpec {
    pub font: FontSpec,
    pub before: f64,
    pub after: f64,
    pub indent: f64,
    /// LaTeX indents the first paragraph after this heading
    pub indent_next: bool,
    /// Word numbering: `lvlText` (e.g. `%1.%2.`) and this level's `numFmt`
    pub lvl_text: String,
    pub num_fmt: String,
}

/// Everything the writer needs about the page and the type.
#[derive(Debug, Clone, PartialEq)]
pub struct Layout {
    /// where the numbers came from: `probe`, `builtin:<class|options>`
    pub source: String,
    pub paper_w: f64,
    pub paper_h: f64,
    pub left: f64,
    pub right: f64,
    pub top: f64,
    pub bottom: f64,
    pub header: f64,
    pub footer: f64,
    pub columns: i64,
    pub col_sep: f64,
    pub body: FontSpec,
    pub baseline: f64,
    pub parindent: f64,
    pub parskip: f64,
    pub rm: String,
    pub sf: String,
    pub tt: String,
    pub cjk: Option<String>,
    pub cjk_sans: Option<String>,
    /// section, subsection, subsubsection, paragraph (or chapter first in book mode)
    pub headings: Vec<HeadingSpec>,
    pub caption_fig: FontSpec,
    pub caption_tab: FontSpec,
    pub caption_sep: String,
    pub label_bold: bool,
    pub label_italic: bool,
    pub table_label_newline: bool,
    pub figure_name: String,
    pub table_name: String,
    pub figure_fmt: String,
    pub table_fmt: String,
    pub abstract_name: String,
    /// `center`, `left` or `runin`
    pub abstract_mode: String,
    pub abstract_font: FontSpec,
    pub abstract_indent: f64,
    pub refname: String,
    pub title: FontSpec,
    pub author: FontSpec,
    pub footnote: f64,
}

// --------------------------------------------------------------------------- //
// probe output

fn probe_map(text: &str) -> HashMap<String, String> {
    let mut m = HashMap::new();
    for line in text.lines() {
        if let Some((k, v)) = line.split_once('=') {
            m.entry(k.trim().to_string()).or_insert_with(|| v.trim().to_string());
        }
    }
    m
}

/// `12.0pt plus 1.0pt` -> 12.0
fn pt(v: &str) -> f64 {
    let v = v.trim();
    let end = v
        .char_indices()
        .find(|(_, c)| !(c.is_ascii_digit() || *c == '.' || *c == '-'))
        .map_or(v.len(), |(i, _)| i);
    v[..end].parse().unwrap_or(0.0)
}

/// `size|series|shape|family|fontname|leftskip|rightskip[|extra]`
fn font_from(v: &str) -> FontSpec {
    let p: Vec<&str> = v.split('|').collect();
    let g = |i: usize| p.get(i).copied().unwrap_or("");
    let family = g(3).to_ascii_lowercase();
    let fontname = g(4).to_ascii_lowercase();
    let mono = ["tt", "pcr", "mono", "courier", "zi4"].iter().any(|k| family.contains(k));
    FontSpec {
        size: g(0).parse().unwrap_or(10.0),
        bold: g(1).starts_with('b') || fontname.contains("bold"),
        italic: matches!(g(2), "it" | "sl") || fontname.contains("italic"),
        smallcaps: g(2) == "sc" || fontname.contains("caps") || fontname.ends_with("c8t"),
        sans: !mono && ["ss", "phv", "sans", "helvet", "arial"].iter().any(|k| family.contains(k) || fontname.contains(k)),
        mono,
        centered: g(5).contains("fil") && g(6).contains("fil"),
    }
}

// --------------------------------------------------------------------------- //
// fonts

/// Word font for a LaTeX family name (`\rmdefault` value or a fontspec name).
pub fn word_font(family: &str, role: &str) -> String {
    let f = family.to_ascii_lowercase();
    let has = |ks: &[&str]| ks.iter().any(|k| f.contains(k));
    if has(&["ptm", "qtm", "ntx", "txr", "termes", "times", "nimbus rom"]) {
        return "Times New Roman".into();
    }
    if has(&["stix"]) {
        return "STIX Two Text".into();
    }
    if has(&["ppl", "qpl", "pagella", "palatino", "pxr", "zpl"]) {
        return "Palatino Linotype".into();
    }
    if has(&["bch", "charter"]) {
        return "Charter".into();
    }
    if has(&["pnc", "qcs", "schola", "century"]) {
        return "Century Schoolbook".into();
    }
    if has(&["pbk", "qbk", "bonum", "bookman"]) {
        return "Bookman Old Style".into();
    }
    if has(&["ugm", "garamond", "garamondx"]) {
        return "Garamond".into();
    }
    if has(&["libertin", "lnx"]) {
        return "Linux Libertine O".into();
    }
    if has(&["put", "utopia", "fourier"]) {
        return "Utopia".into();
    }
    if has(&["phv", "qhv", "heros", "helvet", "arial"]) {
        return "Arial".into();
    }
    if has(&["pcr", "qcr", "cursor", "courier"]) {
        return "Courier New".into();
    }
    if has(&["zi4", "inconsolata"]) {
        return "Consolas".into();
    }
    // Computer / Latin Modern and anything unknown: the closest look most
    // Word installs have
    match role {
        "sf" => "Arial".into(),
        "tt" => "Courier New".into(),
        _ => "Times New Roman".into(),
    }
}

// --------------------------------------------------------------------------- //
// numbering

fn roman(n: i64) -> String {
    let table = [(10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")];
    let mut n = n;
    let mut s = String::new();
    for (v, r) in table {
        while n >= v {
            s.push_str(r);
            n -= v;
        }
    }
    s
}

/// The probe sets section=4, subsection=5, subsubsection=6, paragraph=7
/// (chapter=0). Turn a printed number like `IV.`, `4.5.` or `E.` into Word's
/// `lvlText` and the format of its own level.
fn lvl_text_of(printed: &str, own: i64, levels: &[(i64, usize)]) -> (String, String) {
    let mut out = String::new();
    let mut own_fmt = "decimal".to_string();
    let cs: Vec<char> = printed.chars().collect();
    let mut i = 0;
    while i < cs.len() {
        let c = cs[i];
        if c.is_ascii_alphanumeric() {
            let mut j = i;
            while j < cs.len() && cs[j].is_ascii_alphanumeric() {
                j += 1;
            }
            let tok: String = cs[i..j].iter().collect();
            let mut matched = None;
            for &(val, lvl) in levels {
                let fmt = if tok == val.to_string() {
                    Some("decimal")
                } else if tok == roman(val) && val > 0 {
                    Some("upperRoman")
                } else if tok == roman(val).to_lowercase() && val > 0 {
                    Some("lowerRoman")
                } else if val > 0 && tok.len() == 1 && tok == ((b'A' + (val - 1) as u8) as char).to_string() {
                    Some("upperLetter")
                } else if val > 0 && tok.len() == 1 && tok == ((b'a' + (val - 1) as u8) as char).to_string() {
                    Some("lowerLetter")
                } else {
                    None
                };
                if let Some(f) = fmt {
                    matched = Some((lvl, f));
                    break;
                }
            }
            match matched {
                Some((lvl, f)) => {
                    let _ = write!(out, "%{}", lvl + 1);
                    if levels.iter().any(|&(v, l)| l == lvl && v == own) {
                        own_fmt = f.to_string();
                    }
                }
                None => out.push_str(&tok),
            }
            i = j;
        } else {
            out.push(c);
            i += 1;
        }
    }
    (out.trim().to_string(), own_fmt)
}

/// `\group_begin: {4.5}\group_end: \hskip 1em\relax` -> `4.5`
fn printed_number(fmt: &str) -> String {
    let mut s = fmt.to_string();
    for k in ["\\group_begin:", "\\group_end:", "\\relax", "\\mbox", "\\nobreakspace", "\\ignorespaces"] {
        s = s.replace(k, "");
    }
    if let Some(k) = s.find("\\hskip") {
        s.truncate(k);
    }
    if let Some(k) = s.find("\\quad") {
        s.truncate(k);
    }
    s.chars().filter(|c| !matches!(c, '{' | '}' | '~')).collect::<String>().trim().to_string()
}

// --------------------------------------------------------------------------- //
// building a Layout from probe values

fn from_probe(m: &HashMap<String, String>, book: bool, source: String) -> Layout {
    let g = |k: &str| m.get(k).map(String::as_str).unwrap_or("");
    let num = |k: &str, d: f64| m.get(k).map_or(d, |v| pt(v));
    let one_in = 72.27;
    let paper_w = num("paperwidth", 614.295);
    let paper_h = num("paperheight", 794.97);
    let textwidth = num("textwidth", 345.0);
    let textheight = num("textheight", 550.0);
    let left = one_in + num("hoffset", 0.0) + num("oddsidemargin", 62.0);
    let top_edge = one_in + num("voffset", 0.0) + num("topmargin", 16.0);
    let top = top_edge + num("headheight", 12.0) + num("headsep", 25.0);
    let bottom = (paper_h - top - textheight).max(18.0);
    let footer = (bottom - num("footskip", 30.0)).max(9.0);
    let body = font_from(g("body"));
    let size = |k: &str| m.get(&format!("size.{k}")).and_then(|v| v.split('|').next()?.parse().ok());

    let levels: Vec<(i64, usize)> = if book {
        vec![(0, 0), (4, 1), (5, 2), (6, 3), (7, 4)]
    } else {
        vec![(4, 0), (5, 1), (6, 2), (7, 3)]
    };
    let secnumdepth: i64 = g("secnumdepth").parse().unwrap_or(3);
    let mut headings = Vec::new();
    if book {
        let huge = size("Huge").unwrap_or(24.88);
        headings.push(HeadingSpec {
            font: FontSpec { bold: true, ..FontSpec::plain(huge) },
            before: 50.0,
            after: 40.0,
            indent: 0.0,
            indent_next: false,
            lvl_text: "%1".into(),
            num_fmt: "decimal".into(),
        });
    }
    for (i, name) in ["section", "subsection", "subsubsection", "paragraph"].iter().enumerate() {
        let depth = i as i64 + 1;
        let font = m.get(&format!("sec.{name}")).map_or_else(
            || FontSpec { bold: true, ..FontSpec::plain(body.size) },
            |v| font_from(v),
        );
        let before = num(&format!("secbefore.{name}"), 12.0);
        let after = num(&format!("secafter.{name}"), 6.0);
        let own = if book { depth + 3 } else { depth + 3 };
        let printed = m
            .get(&format!("fmt.{name}"))
            .map(|v| printed_number(v))
            .or_else(|| m.get(&format!("the.{name}")).map(|v| printed_number(v)))
            .unwrap_or_default();
        let (mut lvl_text, num_fmt) = lvl_text_of(&printed, own, &levels);
        if depth > secnumdepth || printed.is_empty() || printed.contains('\\') {
            lvl_text.clear();
        }
        headings.push(HeadingSpec {
            font,
            before: before.abs(),
            after: after.max(0.0),
            indent: num(&format!("secindent.{name}"), 0.0),
            indent_next: before >= 0.0,
            lvl_text,
            num_fmt,
        });
    }

    let fmt_of = |the: &str| -> String {
        let t = printed_number(the);
        if t == "IV" {
            "upperRoman".into()
        } else if t == "iv" {
            "lowerRoman".into()
        } else if t == "D" {
            "upperLetter".into()
        } else {
            "decimal".into()
        }
    };
    let name_of = |fnum: &str, fallback: &str| -> String {
        let s = fnum.replace("\\nobreakspace", " ").replace('~', " ");
        let s = s.split_whitespace().next().unwrap_or(fallback).to_string();
        if s.is_empty() || s.contains('\\') { fallback.to_string() } else { s }
    };
    let figure_name = name_of(g("fnumfigure"), if g("figurename").is_empty() { "Figure" } else { g("figurename") });
    let table_name = name_of(g("fnumtable"), if g("tablename").is_empty() { "Table" } else { g("tablename") });

    // the definition body, after the `macro:#1#2->` parameter text
    let mc_full = g("makecaption");
    let mc = mc_full.split_once("->").map_or(mc_full, |(_, b)| b);
    let ieee = mc.contains("IEEE");
    let caption_sep = if ieee {
        ". ".to_string()
    } else if let Some(k) = mc.find("#1") {
        let rest = &mc[k + 2..];
        match rest.find("#2") {
            Some(e) if e <= 4 => {
                let sep = &rest[..e];
                if sep.trim().is_empty() { " ".to_string() } else { format!("{} ", sep.trim()) }
            }
            _ => ": ".to_string(),
        }
    } else {
        ": ".to_string()
    };

    let absdef = g("abstractdef");
    let abstract_mode = if absdef.contains("IEEE") {
        "runin"
    } else if absdef.contains("center") || absdef.contains("\\section *") || absdef.contains("\\chapter *") {
        "center"
    } else {
        "left"
    };
    let abstract_name = clean_name(if g("abstractname").is_empty() { "Abstract" } else { g("abstractname") });
    let abs_raw = g("abstract");
    let abstract_font = if abs_raw.is_empty() { FontSpec::plain(body.size) } else { font_from(abs_raw) };
    let abstract_indent = abs_raw.rsplit('|').next().map_or(0.0, pt);
    let refname = clean_name(if book && !g("bibname").is_empty() { g("bibname") } else if g("refname").is_empty() { "References" } else { g("refname") });

    let mut cap_fig = m.get("cap.figure").map_or_else(|| FontSpec::plain(body.size), |v| font_from(v));
    let cap_tab = m.get("cap.table").map_or_else(|| cap_fig.clone(), |v| font_from(v));
    cap_fig.centered = false;

    Layout {
        source,
        paper_w,
        paper_h,
        left,
        right: (paper_w - left - textwidth).max(18.0),
        top,
        bottom,
        header: top_edge.max(9.0),
        footer,
        columns: if g("twocol") == "1" { 2 } else { 1 },
        col_sep: num("columnsep", 10.0),
        baseline: num("baselineskip", body.size * 1.2),
        parindent: num("parindent", 15.0),
        parskip: num("parskip", 0.0),
        rm: word_font(if g("rm").is_empty() { "cmr" } else { g("rm") }, "rm"),
        sf: word_font(if g("sf").is_empty() { "cmss" } else { g("sf") }, "sf"),
        tt: word_font(if g("tt").is_empty() { "cmtt" } else { g("tt") }, "tt"),
        cjk: None,
        cjk_sans: None,
        headings,
        caption_fig: cap_fig,
        caption_tab: cap_tab,
        caption_sep,
        label_bold: false,
        label_italic: false,
        table_label_newline: ieee,
        figure_fmt: fmt_of(g("thefigure")),
        table_fmt: fmt_of(g("thetable")),
        figure_name,
        table_name,
        abstract_name,
        abstract_mode: abstract_mode.into(),
        abstract_font,
        abstract_indent,
        refname,
        title: {
            // a class with its own title macros can report the body font here
            let large = size("LARGE").unwrap_or(body.size * 1.7);
            let mut t = m.get("title").map_or_else(|| FontSpec { centered: true, ..FontSpec::plain(large) }, |v| font_from(v));
            if t.size < large * 0.95 {
                t.size = large;
            }
            t
        },
        author: m.get("author").map_or_else(|| FontSpec { centered: true, ..FontSpec::plain(12.0) }, |v| font_from(v)),
        footnote: m.get("footnote").map_or(body.size * 0.8, |v| font_from(v).size),
        body,
    }
}

/// `A\,B\,S\,T\,R\,A\,C\,T` -> `ABSTRACT`
fn clean_name(s: &str) -> String {
    let mut out = String::new();
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        if c == '\\' {
            // drop a control word / symbol
            if it.peek().is_some_and(|c| c.is_ascii_alphabetic()) {
                while it.peek().is_some_and(|c| c.is_ascii_alphabetic()) {
                    it.next();
                }
            } else {
                it.next();
            }
            continue;
        }
        if !matches!(c, '{' | '}') {
            out.push(c);
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

// --------------------------------------------------------------------------- //
// preamble reading

/// `\documentclass[opts]{class}` -> (class, options)
pub fn document_class(preamble: &str) -> (String, Vec<String>) {
    let Some(k) = preamble.find("\\documentclass") else {
        return ("article".into(), Vec::new());
    };
    let rest = &preamble[k + "\\documentclass".len()..];
    let mut opts = Vec::new();
    let mut rest = rest.trim_start();
    if rest.starts_with('[') {
        if let Some(e) = rest.find(']') {
            opts = rest[1..e].split(',').map(|o| o.trim().to_string()).filter(|o| !o.is_empty()).collect();
            rest = &rest[e + 1..];
        }
    }
    let class = rest
        .trim_start()
        .strip_prefix('{')
        .and_then(|r| r.split_once('}'))
        .map_or("article".to_string(), |(c, _)| c.trim().to_string());
    (class, opts)
}

/// options of `\usepackage[...]{name}` (all occurrences, merged), if loaded
fn package_options(preamble: &str, name: &str) -> Option<Vec<String>> {
    let mut found = false;
    let mut opts = Vec::new();
    let mut rest = preamble;
    while let Some(k) = rest.find("\\usepackage") {
        rest = &rest[k + "\\usepackage".len()..];
        let mut r = rest.trim_start();
        let mut o = "";
        if r.starts_with('[') {
            if let Some(e) = r.find(']') {
                o = &r[1..e];
                r = &r[e + 1..];
            }
        }
        let Some(r) = r.trim_start().strip_prefix('{') else { continue };
        let Some((names, _)) = r.split_once('}') else { continue };
        if names.split(',').any(|n| n.trim() == name) {
            found = true;
            opts.extend(split_keyvals(o));
        }
    }
    found.then_some(opts)
}

/// `a=1, b={x,y}, c` -> ["a=1", "b={x,y}", "c"] (top-level commas only)
fn split_keyvals(s: &str) -> Vec<String> {
    let mut out = Vec::new();
    let (mut depth, mut cur) = (0i32, String::new());
    for c in s.chars() {
        match c {
            '{' => {
                depth += 1;
                cur.push(c)
            }
            '}' => {
                depth -= 1;
                cur.push(c)
            }
            ',' if depth == 0 => {
                if !cur.trim().is_empty() {
                    out.push(cur.trim().to_string());
                }
                cur.clear()
            }
            _ => cur.push(c),
        }
    }
    if !cur.trim().is_empty() {
        out.push(cur.trim().to_string());
    }
    out
}

/// every `\cmd{arg}` argument in the preamble
fn command_args<'a>(preamble: &'a str, cmd: &str) -> Vec<&'a str> {
    let mut out = Vec::new();
    let pat = format!("\\{cmd}");
    let mut rest = preamble;
    while let Some(k) = rest.find(&pat) {
        rest = &rest[k + pat.len()..];
        if rest.starts_with(|c: char| c.is_ascii_alphabetic()) {
            continue; // a longer command name
        }
        let r = rest.trim_start();
        let r = if r.starts_with('[') { r.find(']').map_or(r, |e| &r[e + 1..]).trim_start() } else { r };
        if let Some(r) = r.strip_prefix('{') {
            let mut depth = 1;
            for (i, c) in r.char_indices() {
                match c {
                    '{' => depth += 1,
                    '}' => {
                        depth -= 1;
                        if depth == 0 {
                            out.push(&r[..i]);
                            break;
                        }
                    }
                    _ => {}
                }
            }
        }
    }
    out
}

/// A LaTeX length in pt (`2.5cm`, `1in`, `0.8\textwidth` needs `rel`).
fn length_pt(s: &str, em: f64, rel: f64) -> Option<f64> {
    let s: String = s.chars().filter(|c| !c.is_whitespace()).collect();
    let s = s.trim_matches(|c| c == '{' || c == '}');
    for (unit, f) in [("\\textwidth", rel), ("\\linewidth", rel), ("\\paperwidth", rel), ("\\paperheight", rel), ("\\textheight", rel)] {
        if let Some(n) = s.strip_suffix(unit) {
            let v: f64 = if n.is_empty() { 1.0 } else { n.parse().ok()? };
            return Some(v * f);
        }
    }
    let k = s.find(|c: char| c.is_ascii_alphabetic())?;
    let (n, u) = s.split_at(k);
    let v: f64 = n.parse().ok()?;
    let f = match u {
        "pt" => 1.0,
        "bp" => 72.27 / 72.0,
        "in" => 72.27,
        "cm" => 72.27 / 2.54,
        "mm" => 72.27 / 25.4,
        "pc" => 12.0,
        "em" => em,
        "ex" => em * 0.43,
        "dd" => 1.07,
        "cc" => 12.84,
        _ => return None,
    };
    Some(v * f)
}

fn paper_size(name: &str) -> Option<(f64, f64)> {
    let mm = |w: f64, h: f64| (w * 72.27 / 25.4, h * 72.27 / 25.4);
    Some(match name.trim_end_matches("paper") {
        "a4" => mm(210.0, 297.0),
        "a5" => mm(148.0, 210.0),
        "a3" => mm(297.0, 420.0),
        "b5" => mm(176.0, 250.0),
        "b4" => mm(250.0, 353.0),
        "letter" => (8.5 * 72.27, 11.0 * 72.27),
        "legal" => (8.5 * 72.27, 14.0 * 72.27),
        "executive" => (7.25 * 72.27, 10.5 * 72.27),
        _ => return None,
    })
}

/// Apply what the preamble says on top of a class's built-in layout.
fn apply_preamble(l: &mut Layout, preamble: &str) {
    let (class, copts) = document_class(preamble);
    let em = l.body.size;
    // ---- paper and geometry ----
    let geo_opts: Vec<String> = package_options(preamble, "geometry")
        .map(|mut o| {
            for a in command_args(preamble, "geometry") {
                o.extend(split_keyvals(a));
            }
            o
        })
        .unwrap_or_default();
    let has_geometry = package_options(preamble, "geometry").is_some();
    for o in copts.iter().chain(geo_opts.iter()) {
        if let Some((w, h)) = paper_size(o) {
            if (w - l.paper_w).abs() > 1.0 || (h - l.paper_h).abs() > 1.0 {
                // standard classes centre the same text block on the new paper
                let dw = w - l.paper_w;
                let dh = h - l.paper_h;
                l.paper_w = w;
                l.paper_h = h;
                l.left += dw / 2.0;
                l.right += dw / 2.0;
                l.bottom += dh;
            }
        }
    }
    if has_geometry {
        let mut kv: HashMap<String, String> = HashMap::new();
        let mut flags: Vec<String> = Vec::new();
        for o in &geo_opts {
            match o.split_once('=') {
                Some((k, v)) => {
                    kv.insert(k.trim().to_string(), v.trim().to_string());
                }
                None => flags.push(o.trim().to_string()),
            }
        }
        if let Some(p) = kv.get("paper").and_then(|p| paper_size(p)) {
            l.paper_w = p.0;
            l.paper_h = p.1;
        }
        let (pw, ph) = (l.paper_w, l.paper_h);
        if let Some(v) = kv.get("paperwidth").and_then(|v| length_pt(v, em, pw)) {
            l.paper_w = v;
        }
        if let Some(v) = kv.get("paperheight").and_then(|v| length_pt(v, em, ph)) {
            l.paper_h = v;
        }
        if flags.iter().any(|f| f == "landscape") {
            std::mem::swap(&mut l.paper_w, &mut l.paper_h);
        }
        let (pw, ph) = (l.paper_w, l.paper_h);
        let get = |keys: &[&str], rel: f64| keys.iter().find_map(|k| kv.get(*k).and_then(|v| length_pt(v, em, rel)));
        let pair = |key: &str, rel: f64| -> (Option<f64>, Option<f64>) {
            kv.get(key).map_or((None, None), |v| {
                let v = v.trim_matches(|c| c == '{' || c == '}');
                let mut it = v.split(',');
                let a = it.next().and_then(|x| length_pt(x, em, rel));
                let b = it.next().and_then(|x| length_pt(x, em, rel)).or(a);
                (a, b)
            })
        };
        let margin = get(&["margin"], pw);
        let (hm_l, hm_r) = pair("hmargin", pw);
        let (vm_t, vm_b) = pair("vmargin", ph);
        let (tot_w, tot_h) = pair("total", pw);
        let (body_w, body_h) = pair("body", pw);
        let mut left = get(&["left", "lmargin", "inner"], pw).or(hm_l).or(margin);
        let mut right = get(&["right", "rmargin", "outer"], pw).or(hm_r).or(margin);
        let mut width = get(&["textwidth", "width"], pw).or(tot_w).or(body_w);
        let mut topm = get(&["top", "tmargin"], ph).or(vm_t).or(margin);
        let mut botm = get(&["bottom", "bmargin"], ph).or(vm_b).or(margin);
        let mut height = get(&["textheight", "height"], ph).or(tot_h.map(|_| pair("total", ph).1.unwrap_or(0.0))).or(body_h.map(|_| pair("body", ph).1.unwrap_or(0.0)));
        let hscale: f64 = kv.get("hscale").or(kv.get("scale")).and_then(|v| v.parse().ok()).unwrap_or(0.7);
        let vscale: f64 = kv.get("vscale").or(kv.get("scale")).and_then(|v| v.parse().ok()).unwrap_or(0.7);
        // horizontal: two of (left, width, right) fix the third; ratio 1:1
        match (left, width, right) {
            (Some(a), _, Some(b)) => width = Some(pw - a - b),
            (Some(a), Some(w), None) => right = Some(pw - a - w),
            (None, Some(w), Some(b)) => left = Some(pw - b - w),
            (None, Some(w), None) => {
                left = Some((pw - w) / 2.0);
                right = left
            }
            (Some(a), None, None) => {
                right = Some(a);
                width = Some(pw - 2.0 * a)
            }
            (None, None, Some(b)) => {
                left = Some(b);
                width = Some(pw - 2.0 * b)
            }
            (None, None, None) => {
                width = Some(pw * hscale);
                left = Some((pw - pw * hscale) / 2.0);
                right = left
            }
        }
        // vertical: ratio top:bottom = 2:3 when only the height is known
        match (topm, height, botm) {
            (Some(a), _, Some(b)) => height = Some(ph - a - b),
            (Some(a), Some(h), None) => botm = Some(ph - a - h),
            (None, Some(h), Some(b)) => topm = Some(ph - b - h),
            (None, Some(h), None) => {
                topm = Some((ph - h) * 0.4);
                botm = Some((ph - h) * 0.6)
            }
            (Some(a), None, None) => {
                botm = Some(a * 1.5);
                height = Some(ph - 2.5 * a)
            }
            (None, None, Some(b)) => {
                topm = Some(b / 1.5);
                height = Some(ph - b - b / 1.5)
            }
            (None, None, None) => {
                let h = ph * vscale;
                topm = Some((ph - h) * 0.4);
                botm = Some((ph - h) * 0.6);
                height = Some(h)
            }
        }
        let _ = (width, height);
        l.left = left.unwrap_or(l.left).max(0.0);
        l.right = right.unwrap_or(l.right).max(0.0);
        l.top = topm.unwrap_or(l.top).max(0.0);
        l.bottom = botm.unwrap_or(l.bottom).max(0.0);
        if flags.iter().any(|f| f == "includehead" || f == "includeheadfoot") {
            l.top += 37.0;
        }
        if flags.iter().any(|f| f == "includefoot" || f == "includeheadfoot") {
            l.bottom += 30.0;
        }
        l.header = (l.top - 37.0).max(9.0).min(l.top);
        l.footer = (l.bottom - 30.0).max(9.0).min(l.bottom);
        if let Some(v) = get(&["columnsep"], pw) {
            l.col_sep = v;
        }
        if flags.iter().any(|f| f == "twocolumn") {
            l.columns = 2;
        }
    }
    if copts.iter().any(|o| o == "twocolumn") {
        l.columns = 2;
    }
    if copts.iter().any(|o| o == "onecolumn") {
        l.columns = 1;
    }
    // ---- line spacing ----
    let mut stretch = None;
    for a in command_args(preamble, "linespread") {
        stretch = a.trim().parse::<f64>().ok().or(stretch);
    }
    if let Some(v) = preamble.find("\\baselinestretch").and_then(|k| command_args(&preamble[k..], "baselinestretch").first().and_then(|a| a.trim().parse().ok())) {
        stretch = Some(v);
    }
    if preamble.contains("\\onehalfspacing") {
        stretch = Some(match l.body.size as i64 { 11 => 1.213, 12 => 1.241, _ => 1.25 });
    }
    if preamble.contains("\\doublespacing") {
        stretch = Some(match l.body.size as i64 { 11 => 1.618, 12 => 1.655, _ => 1.667 });
    }
    for a in command_args(preamble, "setstretch") {
        stretch = a.trim().parse::<f64>().ok().or(stretch);
    }
    if let Some(s) = stretch {
        l.baseline *= s;
    }
    // ---- paragraph shape ----
    if package_options(preamble, "parskip").is_some() {
        l.parindent = 0.0;
        l.parskip = l.baseline * 0.5;
    }
    for (name, slot) in [("parindent", 0), ("parskip", 1)] {
        let pat = format!("\\setlength{{\\{name}}}");
        let pat2 = format!("\\setlength\\{name}");
        for p in [pat, pat2] {
            if let Some(k) = preamble.rfind(&p) {
                let rest = &preamble[k + p.len()..];
                let r = rest.trim_start();
                let val = if let Some(r) = r.strip_prefix('{') { r.split('}').next() } else { r.split_whitespace().next() };
                if let Some(v) = val.and_then(|v| length_pt(v, em, l.paper_w)) {
                    if slot == 0 { l.parindent = v } else { l.parskip = v }
                }
            }
        }
    }
    // ---- fonts ----
    let pkgs: &[(&str, &str, &str)] = &[
        ("times", "rm", "ptm"), ("mathptmx", "rm", "ptm"), ("newtxtext", "rm", "ptm"), ("txfonts", "rm", "ptm"),
        ("tgtermes", "rm", "ptm"), ("mathpazo", "rm", "ppl"), ("palatino", "rm", "ppl"), ("newpxtext", "rm", "ppl"),
        ("pxfonts", "rm", "ppl"), ("tgpagella", "rm", "ppl"), ("charter", "rm", "bch"), ("XCharter", "rm", "bch"),
        ("bookman", "rm", "pbk"), ("tgbonum", "rm", "pbk"), ("newcent", "rm", "pnc"), ("tgschola", "rm", "pnc"),
        ("libertine", "rm", "libertine"), ("libertinus", "rm", "libertine"), ("stix", "rm", "stix"), ("stix2", "rm", "stix"),
        ("ebgaramond", "rm", "garamond"), ("garamondx", "rm", "garamond"), ("utopia", "rm", "utopia"), ("fourier", "rm", "utopia"),
        ("helvet", "sf", "phv"), ("tgheros", "sf", "phv"), ("courier", "tt", "pcr"), ("inconsolata", "tt", "zi4"),
        ("lmodern", "rm", "lmr"),
    ];
    for (p, role, fam) in pkgs {
        if package_options(preamble, p).is_some() {
            let f = word_font(fam, role);
            match *role {
                "rm" => l.rm = f,
                "sf" => l.sf = f,
                _ => l.tt = f,
            }
        }
    }
    if preamble.contains("\\familydefault}{\\sfdefault}") || preamble.contains("\\familydefault{\\sfdefault}") {
        l.body.sans = true;
    }
    // ---- names (\renewcommand{\figurename}{...}) ----
    for (cmd, slot) in [("figurename", 0), ("tablename", 1), ("refname", 2), ("abstractname", 3), ("bibname", 4)] {
        for p in [format!("\\renewcommand{{\\{cmd}}}"), format!("\\renewcommand\\{cmd}"), format!("\\def\\{cmd}")] {
            if let Some(k) = preamble.rfind(&p) {
                let r = preamble[k + p.len()..].trim_start();
                if let Some(v) = r.strip_prefix('{').and_then(|r| r.split('}').next()) {
                    let v = clean_name(v);
                    match slot {
                        0 => l.figure_name = v,
                        1 => l.table_name = v,
                        2 => l.refname = v,
                        3 => l.abstract_name = v,
                        _ => {
                            if class == "book" || class == "report" {
                                l.refname = v
                            }
                        }
                    }
                }
            }
        }
    }
    // babel captions
    if let Some(opts) = package_options(preamble, "babel") {
        let lang = opts.iter().rev().find(|o| !o.contains('=')).cloned().unwrap_or_default();
        let names: Option<(&str, &str, &str, &str)> = match lang.as_str() {
            "ngerman" | "german" | "naustrian" => Some(("Abbildung", "Tabelle", "Zusammenfassung", "Literatur")),
            "french" | "francais" => Some(("Figure", "Table", "Résumé", "Références")),
            "spanish" => Some(("Figura", "Cuadro", "Resumen", "Referencias")),
            "italian" => Some(("Figura", "Tabella", "Sommario", "Riferimenti bibliografici")),
            "portuguese" | "brazil" => Some(("Figura", "Tabela", "Resumo", "Referências")),
            "russian" => Some(("Рис.", "Таблица", "Аннотация", "Список литературы")),
            _ => None,
        };
        if let Some((f, t, a, r)) = names {
            l.figure_name = f.into();
            l.table_name = t.into();
            l.abstract_name = a.into();
            l.refname = r.into();
        }
    }
    apply_caption_options(l, preamble);
}

/// caption package / `\captionsetup` options (both layout sources).
fn apply_caption_options(l: &mut Layout, preamble: &str) {
    let mut opts = package_options(preamble, "caption").unwrap_or_default();
    for a in command_args(preamble, "captionsetup") {
        opts.extend(split_keyvals(a));
    }
    let size_of = |v: &str, base: f64| -> Option<f64> {
        let steps = [("tiny", -5.0), ("scriptsize", -3.0), ("footnotesize", -2.0), ("small", -1.0), ("normalsize", 0.0), ("large", 2.0), ("Large", 4.0)];
        steps.iter().find(|(k, _)| v.split(',').any(|x| x.trim() == *k)).map(|(_, d)| (base + d).max(5.0))
    };
    for o in opts {
        let (k, v) = o.split_once('=').map_or((o.as_str(), ""), |(k, v)| (k.trim(), v.trim().trim_matches(|c| c == '{' || c == '}')));
        match k {
            "font" => {
                if let Some(s) = size_of(v, l.body.size) {
                    l.caption_fig.size = s;
                    l.caption_tab.size = s;
                }
                if v.contains("it") {
                    l.caption_fig.italic = true;
                    l.caption_tab.italic = true;
                }
                if v.contains("sf") {
                    l.caption_fig.sans = true;
                    l.caption_tab.sans = true;
                }
            }
            "small" | "footnotesize" | "scriptsize" => {
                if let Some(s) = size_of(k, l.body.size) {
                    l.caption_fig.size = s;
                    l.caption_tab.size = s;
                }
            }
            "labelfont" => {
                l.label_bold = v.contains("bf");
                l.label_italic = v.contains("it");
            }
            "bf" => l.label_bold = true,
            "labelsep" => {
                l.caption_sep = match v {
                    "period" => ". ".into(),
                    "space" => " ".into(),
                    "quad" => "\u{2003}".into(),
                    "endash" => " \u{2013} ".into(),
                    "none" => "".into(),
                    "newline" => "\n".into(),
                    _ => ": ".into(),
                }
            }
            _ => {}
        }
    }
}

// --------------------------------------------------------------------------- //
// public entry

/// The layout for `preamble`: a probe run when asked and possible, otherwise
/// the closest built-in class table adjusted by the preamble.
pub fn derive(preamble: &str, base_dir: &str, book: bool, probe: bool) -> Layout {
    let (class, opts) = document_class(preamble);
    let mut l = if probe {
        match run_probe(preamble, base_dir) {
            Some(m) => {
                let mut l = from_probe(&m, book, "probe".into());
                apply_caption_options(&mut l, preamble);
                l
            }
            None => builtin(&class, &opts, preamble, book),
        }
    } else {
        builtin(&class, &opts, preamble, book)
    };
    // CJK documents
    let ctex = class.starts_with("ctex")
        || ["ctex", "xeCJK", "CJKutf8", "CJK"].iter().any(|p| package_options(preamble, p).is_some());
    if ctex {
        let mac = preamble.contains("fontset=mac");
        l.cjk = Some(if mac { "Songti SC" } else { "SimSun" }.into());
        l.cjk_sans = Some(if mac { "Heiti SC" } else { "SimHei" }.into());
        if class.starts_with("ctex") && l.figure_name == "Figure" {
            l.figure_name = "图".into();
            l.table_name = "表".into();
            l.abstract_name = "摘要".into();
            l.refname = "参考文献".into();
        }
    }
    l
}

fn builtin(class: &str, opts: &[String], preamble: &str, book: bool) -> Layout {
    // entries: "@@ class|options" then key=value lines
    let mut best: Option<(i64, &str, &str)> = None;
    let want_size = opts.iter().find(|o| o.ends_with("pt")).cloned();
    let want_twocol = opts.iter().any(|o| o == "twocolumn");
    for chunk in BUILTIN.split("@@ ").skip(1) {
        let (head, body) = chunk.split_once('\n').unwrap_or((chunk, ""));
        let (c, o) = head.split_once('|').unwrap_or((head, ""));
        let o: Vec<&str> = o.split(',').map(str::trim).filter(|x| !x.is_empty()).collect();
        let mut score: i64 = 0;
        if c == class {
            score += 100;
        } else if c == "article" {
            score += 10;
        } else {
            continue;
        }
        let size = o.iter().find(|x| x.ends_with("pt")).map(|s| s.to_string());
        if size == want_size {
            score += 8;
        } else if size.is_none() && want_size.is_none() {
            score += 8;
        }
        if o.contains(&"twocolumn") == want_twocol {
            score += 4;
        }
        for x in &o {
            if opts.iter().any(|y| y == x) {
                score += 3;
            } else {
                score -= 2;
            }
        }
        if best.is_none_or(|(s, _, _)| score > s) {
            best = Some((score, head, body));
        }
    }
    let (_, head, body) = best.unwrap_or((0, "article|", ""));
    let mut m = probe_map(body);
    // size option on another class's table: scale the body size
    if !head.starts_with(&format!("{class}|")) {
        if let Some(sz) = want_size.as_deref().and_then(|s| s.trim_end_matches("pt").parse::<f64>().ok()) {
            m.insert("body".into(), format!("{sz}|m|n|cmr|cmr|0pt|0pt"));
            m.insert("baselineskip".into(), format!("{}pt", sz * 1.2));
        }
    }
    let mut l = from_probe(&m, book, format!("builtin:{head}"));
    apply_preamble(&mut l, preamble);
    l
}

// --------------------------------------------------------------------------- //
// live probe

fn which(exe: &str) -> Option<std::path::PathBuf> {
    let path = std::env::var_os("PATH")?;
    std::env::split_paths(&path).map(|d| d.join(exe)).find(|p| p.is_file())
}

/// Compile the preamble with the probe body; the values it writes, if any.
pub fn run_probe(preamble: &str, base_dir: &str) -> Option<HashMap<String, String>> {
    let engines = ["xelatex", "lualatex", "pdflatex", "tectonic"];
    let engine = engines.iter().find(|e| which(e).is_some())?;
    static SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let seq = SEQ.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("tex2word-layout-{}-{}", std::process::id(), seq));
    std::fs::create_dir_all(&dir).ok()?;
    let tex = dir.join("probe.tex");
    let mut doc = preamble.to_string();
    doc.push_str("\n\\begin{document}\n");
    doc.push_str(PROBE_BODY);
    std::fs::write(&tex, doc).ok()?;
    let base = std::fs::canonicalize(base_dir).map(|p| p.display().to_string()).unwrap_or_else(|_| base_dir.to_string());
    let mut cmd = std::process::Command::new(engine);
    if *engine == "tectonic" {
        cmd.arg("--chatter").arg("minimal").arg("-Z").arg(format!("search-path={base}")).arg("-Z").arg("continue-on-errors")
            .arg("--keep-intermediates").arg("--outdir").arg(&dir).arg(&tex);
    } else {
        cmd.arg("-interaction=nonstopmode").arg("-output-directory").arg(&dir).arg(&tex)
            .env("TEXINPUTS", format!("{base}{}", if cfg!(windows) { ";" } else { ":" }));
    }
    cmd.current_dir(&dir)
        .stdin(std::process::Stdio::null())
        .stdout(std::process::Stdio::null())
        .stderr(std::process::Stdio::null());
    let timeout = std::env::var("TEX2WORD_PROBE_TIMEOUT").ok().and_then(|v| v.parse().ok()).unwrap_or(120u64);
    let mut child = cmd.spawn().ok()?;
    let start = std::time::Instant::now();
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if start.elapsed().as_secs() < timeout => std::thread::sleep(std::time::Duration::from_millis(50)),
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break;
            }
        }
    }
    // the title block goes to a second file: \\maketitle can fail on some classes
    let out = std::fs::read_to_string(dir.join("probe.t2w")).ok();
    let out_b = std::fs::read_to_string(dir.join("probe.t2wb")).unwrap_or_default();
    let _ = std::fs::remove_dir_all(&dir);
    let m = probe_map(&format!("{}\n{out_b}", out?));
    m.contains_key("textwidth").then_some(m)
}

// --------------------------------------------------------------------------- //
// output: Word styles, page setup, numbering

fn tw(pt_val: f64) -> i64 {
    (pt_val * 20.0 * 72.0 / 72.27).round() as i64
}

fn half_pts(pt_val: f64) -> i64 {
    (pt_val * 2.0 * 72.0 / 72.27).round().max(2.0) as i64
}

impl Layout {
    fn rpr(&self, f: &FontSpec, extra_bold: bool) -> String {
        let mut s = String::from("<w:rPr>");
        if f.sans || f.mono {
            let n = if f.mono { &self.tt } else { &self.sf };
            let ea = self.cjk_sans.as_deref().map_or(String::new(), |c| format!(" w:eastAsia=\"{c}\""));
            let _ = write!(s, "<w:rFonts w:ascii=\"{n}\" w:hAnsi=\"{n}\" w:cs=\"{n}\"{ea}/>");
        }
        if f.bold || extra_bold {
            s.push_str("<w:b/><w:bCs/>");
        }
        if f.italic {
            s.push_str("<w:i/><w:iCs/>");
        }
        if f.smallcaps {
            s.push_str("<w:smallCaps/>");
        }
        let h = half_pts(f.size);
        let _ = write!(s, "<w:sz w:val=\"{h}\"/><w:szCs w:val=\"{h}\"/>");
        s.push_str("</w:rPr>");
        s
    }

    fn pstyle(&self, id: &str, name: &str, based: &str, ppr: &str, rpr: &str) -> String {
        format!(
            "<w:style w:type=\"paragraph\" w:styleId=\"{id}\"><w:name w:val=\"{name}\"/><w:basedOn w:val=\"{based}\"/><w:next w:val=\"Normal\"/><w:qFormat/><w:pPr>{ppr}</w:pPr>{rpr}</w:style>"
        )
    }

    /// line spacing as LaTeX's fixed baselineskip ("at least", so tall math grows)
    fn line(&self, baseline: f64) -> String {
        format!("w:line=\"{}\" w:lineRule=\"atLeast\"", tw(baseline))
    }

    /// `word/styles.xml`
    pub fn styles_xml(&self) -> Vec<u8> {
        let rm = &self.rm;
        let ea = self.cjk.as_deref().map_or(String::new(), |c| format!(" w:eastAsia=\"{c}\""));
        let body_font = if self.body.sans { &self.sf } else { rm };
        let bh = half_pts(self.body.size);
        let mut x = String::from("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:styles xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">");
        let _ = write!(
            x,
            "<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"{body_font}\" w:hAnsi=\"{body_font}\" w:cs=\"{body_font}\"{ea}/><w:sz w:val=\"{bh}\"/><w:szCs w:val=\"{bh}\"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:snapToGrid w:val=\"0\"/><w:spacing w:before=\"0\" w:after=\"{}\" {}/></w:pPr></w:pPrDefault></w:docDefaults>",
            tw(self.parskip),
            self.line(self.baseline)
        );
        let _ = write!(
            x,
            "<w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/><w:pPr><w:ind w:firstLine=\"{}\"/><w:jc w:val=\"both\"/></w:pPr></w:style>",
            tw(self.parindent)
        );
        let noind = "<w:ind w:left=\"0\" w:right=\"0\" w:firstLine=\"0\"/>";
        let center_or = |c: bool| if c { "<w:jc w:val=\"center\"/>" } else { "<w:jc w:val=\"left\"/>" };
        let small_line = |size: f64| self.line(size * 1.2);
        // title block
        x.push_str(&self.pstyle("Title", "Title", "Normal",
            &format!("<w:spacing w:before=\"0\" w:after=\"{}\" {}/>{noind}{}", tw(self.title.size * 0.8), small_line(self.title.size), center_or(self.title.centered)),
            &self.rpr(&self.title, false)));
        x.push_str(&self.pstyle("Subtitle", "Subtitle", "Normal",
            &format!("<w:spacing w:before=\"0\" w:after=\"{}\" {}/>{noind}{}", tw(4.0), small_line(self.author.size), center_or(self.author.centered)),
            &self.rpr(&self.author, false)));
        // headings
        for (i, h) in self.headings.iter().enumerate() {
            let lvl = i + 1;
            if lvl > 5 {
                break;
            }
            let jc = if h.font.centered { "<w:jc w:val=\"center\"/>" } else { "<w:jc w:val=\"left\"/>" };
            let ind = format!("<w:ind w:left=\"{}\" w:right=\"0\" w:firstLine=\"0\"/>", tw(h.indent.max(0.0)));
            x.push_str(&self.pstyle(&format!("Heading{lvl}"), &format!("heading {lvl}"), "Normal",
                &format!("<w:keepNext/><w:spacing w:before=\"{}\" w:after=\"{}\" {}/>{ind}{jc}<w:outlineLvl w:val=\"{}\"/>",
                    tw(h.before), tw(h.after), small_line(h.font.size.max(self.body.size)), lvl - 1),
                &self.rpr(&h.font, false)));
        }
        for lvl in (self.headings.len() + 1)..=5 {
            x.push_str(&self.pstyle(&format!("Heading{lvl}"), &format!("heading {lvl}"), "Normal",
                &format!("<w:keepNext/><w:spacing w:before=\"{}\" w:after=\"0\"/>{noind}<w:outlineLvl w:val=\"{}\"/>", tw(self.baseline * 0.5), lvl - 1),
                &self.rpr(&FontSpec { bold: true, ..FontSpec::plain(self.body.size) }, false)));
        }
        // captions
        let cap = |id: &str, name: &str, f: &FontSpec| {
            self.pstyle(id, name, "Normal",
                &format!("<w:spacing w:before=\"{}\" w:after=\"{}\" {}/>{noind}<w:jc w:val=\"both\"/>", tw(10.0), tw(10.0), small_line(f.size)),
                &self.rpr(f, false))
        };
        x.push_str(&cap("Caption", "caption", &self.caption_fig));
        x.push_str(&cap("CaptionTable", "Caption Table", &self.caption_tab).replace("<w:basedOn w:val=\"Normal\"/>", "<w:basedOn w:val=\"Caption\"/>"));
        // abstract
        let ai = tw(self.abstract_indent);
        x.push_str(&self.pstyle("Abstract", "Abstract", "Normal",
            &format!("<w:spacing w:before=\"0\" w:after=\"0\" {}/><w:ind w:left=\"{ai}\" w:right=\"{ai}\" w:firstLine=\"{}\"/><w:jc w:val=\"both\"/>",
                small_line(self.abstract_font.size), if self.abstract_mode == "center" { tw(self.parindent) } else { 0 }),
            &self.rpr(&FontSpec { bold: false, ..self.abstract_font.clone() }, false)));
        let at_center = self.abstract_mode == "center";
        x.push_str(&self.pstyle("AbstractTitle", "Abstract Title", "Normal",
            &format!("<w:keepNext/><w:spacing w:before=\"{}\" w:after=\"{}\"/>{noind}{}", tw(self.baseline), tw(self.baseline * 0.4), center_or(at_center)),
            &self.rpr(&FontSpec { bold: true, ..FontSpec::plain(self.abstract_font.size) }, false)));
        // other blocks
        x.push_str(&self.pstyle("Quote", "Quote", "Normal", &format!("<w:ind w:left=\"{}\" w:right=\"{}\" w:firstLine=\"0\"/>", tw(25.0), tw(25.0)), ""));
        x.push_str(&self.pstyle("SourceCode", "Source Code", "Normal",
            &format!("<w:spacing w:before=\"0\" w:after=\"0\" {}/>{noind}<w:jc w:val=\"left\"/>", small_line(self.body.size)),
            &format!("<w:rPr><w:rFonts w:ascii=\"{t}\" w:hAnsi=\"{t}\" w:cs=\"{t}\"/><w:sz w:val=\"{h}\"/><w:szCs w:val=\"{h}\"/></w:rPr>", t = self.tt, h = half_pts(self.body.size * 0.9))));
        x.push_str(&self.pstyle("Bibliography", "Bibliography", "Normal",
            &format!("<w:spacing w:before=\"0\" w:after=\"{}\"/><w:ind w:left=\"{}\" w:hanging=\"{}\"/><w:jc w:val=\"both\"/>", tw(self.baseline * 0.3), tw(self.body.size * 2.2), tw(self.body.size * 2.2)), ""));
        x.push_str(&self.pstyle("FootnoteText", "footnote text", "Normal",
            &format!("<w:spacing w:before=\"0\" w:after=\"0\" {}/><w:ind w:firstLine=\"{}\"/>", small_line(self.footnote), tw(self.parindent)),
            &self.rpr(&FontSpec::plain(self.footnote), false)));
        let tt = |id: &str, name: &str, size: f64, based: &str| {
            self.pstyle(id, name, based,
                &format!("<w:spacing w:before=\"20\" w:after=\"20\" {}/>{noind}", small_line(size)),
                &self.rpr(&FontSpec::plain(size), false))
        };
        x.push_str(&tt("TableText", "Table Text", self.body.size, "Normal"));
        x.push_str(&tt("TableText9", "Table Text Small", self.body.size - 1.0, "TableText"));
        x.push_str(&tt("TableText8", "Table Text Smaller", self.body.size - 2.0, "TableText"));
        x.push_str("<w:style w:type=\"character\" w:styleId=\"Hyperlink\"><w:name w:val=\"Hyperlink\"/><w:rPr><w:color w:val=\"0563C1\"/></w:rPr></w:style>");
        x.push_str("<w:style w:type=\"character\" w:styleId=\"FootnoteReference\"><w:name w:val=\"footnote reference\"/><w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr></w:style>");
        x.push_str("</w:styles>");
        x.into_bytes()
    }

    /// `w:pgSz` and `w:pgMar` attributes
    pub fn page(&self) -> (Vec<(String, String)>, Vec<(String, String)>) {
        let a = |k: &str, v: i64| (k.to_string(), v.to_string());
        (
            vec![a("w:w", tw(self.paper_w)), a("w:h", tw(self.paper_h))],
            vec![
                a("w:top", tw(self.top)),
                a("w:right", tw(self.right)),
                a("w:bottom", tw(self.bottom)),
                a("w:left", tw(self.left)),
                a("w:header", tw(self.header)),
                a("w:footer", tw(self.footer)),
                a("w:gutter", 0),
            ],
        )
    }

    /// the heading `w:abstractNum` (id 2), replacing the default one
    pub fn heading_numbering(&self) -> String {
        let mut x = String::from("<w:abstractNum w:abstractNumId=\"2\">\n    <w:multiLevelType w:val=\"multilevel\"/>\n");
        for (i, h) in self.headings.iter().enumerate().take(4) {
            let fmt = if h.lvl_text.is_empty() { "none" } else { h.num_fmt.as_str() };
            let _ = write!(
                x,
                "    <w:lvl w:ilvl=\"{i}\">\n      <w:start w:val=\"1\"/><w:numFmt w:val=\"{fmt}\"/><w:pStyle w:val=\"Heading{}\"/><w:suff w:val=\"space\"/><w:lvlText w:val=\"{}\"/>\n      <w:lvlJc w:val=\"left\"/>\n      <w:pPr><w:ind w:left=\"0\" w:hanging=\"0\"/></w:pPr>\n    </w:lvl>\n",
                i + 1,
                xml_attr(&h.lvl_text)
            );
        }
        x.push_str("  </w:abstractNum>");
        x
    }
}

fn xml_attr(s: &str) -> String {
    s.replace('&', "&amp;").replace('"', "&quot;").replace('<', "&lt;").replace('>', "&gt;")
}

/// Swap the heading numbering definition in a `numbering.xml`.
pub fn patch_numbering(numbering: &[u8], heading: &str) -> Vec<u8> {
    let s = String::from_utf8_lossy(numbering).into_owned();
    let Some(a) = s.find("<w:abstractNum w:abstractNumId=\"2\">") else { return numbering.to_vec() };
    let Some(rel) = s[a..].find("</w:abstractNum>") else { return numbering.to_vec() };
    let b = a + rel + "</w:abstractNum>".len();
    format!("{}{}{}", &s[..a], heading, &s[b..]).into_bytes()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn numbering_from_printed_numbers() {
        let lv = [(4, 0), (5, 1), (6, 2), (7, 3)];
        assert_eq!(lvl_text_of("4.5.", 5, &lv), ("%1.%2.".into(), "decimal".into()));
        assert_eq!(lvl_text_of("IV.", 4, &lv), ("%1.".into(), "upperRoman".into()));
        assert_eq!(lvl_text_of("E.", 5, &lv), ("%2.".into(), "upperLetter".into()));
        assert_eq!(lvl_text_of("6)", 6, &lv), ("%3)".into(), "decimal".into()));
        assert_eq!(printed_number("\\group_begin: {4.5}\\group_end: \\hskip 1em\\relax "), "4.5");
    }

    #[test]
    fn geometry_margins() {
        let l = builtin("article", &["a4paper".into()], "\\documentclass[a4paper]{article}\\usepackage[margin=2cm]{geometry}", false);
        assert!((l.left - 56.9).abs() < 0.5, "{}", l.left);
        assert!((l.paper_w - 597.5).abs() < 1.0);
    }
}
