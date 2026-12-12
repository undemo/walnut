use super::Entry;
use leaf_core::{
    TextRange,
    block::{Block, BlockKind},
    normalize::Mapped,
};
use tree_sitter::{Node, Tree};
use ulid::Ulid;
use xxhash_rust::xxh3::xxh3_128;
type K = BlockKind;
#[derive(Clone, Copy)]
struct Region {
    from: usize,
    to: usize,
    kind: Option<K>,
    level: u8,
}
fn region(n: Node, kind: Option<K>) -> Region {
    Region {
        from: n.start_byte(),
        to: n.end_byte(),
        kind,
        level: 0,
    }
}
fn env<'a>(n: Node<'_>, source: &'a str) -> &'a str {
    n.child_by_field_name("begin")
        .and_then(|s| s.child_by_field_name("name"))
        .map_or("", |s| source[s.byte_range()].trim_matches(['{', '}']))
}
fn heading(n: Node) -> Option<Region> {
    let levels = [
        "part",
        "chapter",
        "section",
        "subsection",
        "subsubsection",
        "paragraph",
        "subparagraph",
    ];
    let level = levels.iter().position(|k| *k == n.kind())?;
    let title = n.child_by_field_name("text")?;
    Some(Region {
        from: n.start_byte(),
        to: title.end_byte(),
        kind: Some(K::Heading),
        level: u8::try_from(level + 1).ok()?,
    })
}
fn collect(n: Node, source: &str, bounds: &mut Vec<Region>, nested: &mut Vec<Region>) {
    if let Some(title) = heading(n) {
        bounds.push(title);
    }
    match n.kind() {
        "math_environment" | "displayed_equation" => {
            bounds.push(region(n, Some(K::Equation)));
            return;
        }
        "caption" | "enum_item" => {
            let kind = if n.kind() == "caption" {
                K::Caption
            } else {
                K::ListItem
            };
            bounds.push(region(n, Some(kind)));
            return;
        }
        "begin" | "end" | "label_definition" | "latex_include" | "line_comment"
        | "block_comment" => {
            bounds.push(region(n, None));
            return;
        }
        "generic_environment" => match env(n, source) {
            name if leaf_core::block::illustrated(name) => {
                bounds.push(region(n, Some(K::Environment)));
                captions(n, nested);
                return;
            }
            "document" | "abstract" | "itemize" | "enumerate" => {}
            _ => nested.push(region(n, Some(K::Environment))),
        },
        _ => {}
    }
    let mut cursor = n.walk();
    for child in n.named_children(&mut cursor) {
        collect(child, source, bounds, nested);
    }
}
fn captions(n: Node, out: &mut Vec<Region>) {
    if n.kind() == "caption" {
        out.push(region(n, Some(K::Caption)));
        return;
    }
    let mut c = n.walk();
    for ch in n.named_children(&mut c) {
        captions(ch, out);
    }
}
fn paragraphs(text: &str, lo: usize, hi: usize, out: &mut Vec<Region>) {
    let mut pos = lo;
    let mut start = None;
    for line in text[lo..hi].split_inclusive('\n') {
        if line.trim().is_empty() {
            if let Some(from) = start.take() {
                out.push(Region {
                    from,
                    to: pos,
                    kind: Some(K::Paragraph),
                    level: 0,
                });
            }
        } else {
            start.get_or_insert(pos);
        }
        pos += line.len();
    }
    if let Some(from) = start {
        out.push(Region {
            from,
            to: hi,
            kind: Some(K::Paragraph),
            level: 0,
        });
    }
}
pub fn entries(path: &str, text: &str, tree: &Tree) -> Vec<Entry> {
    let mut boundaries = vec![];
    let mut ranges = vec![];
    collect(tree.root_node(), text, &mut boundaries, &mut ranges);
    boundaries.sort_by_key(|r| (r.from, std::cmp::Reverse(r.to)));
    let mut last = 0;
    for r in boundaries {
        if r.from < last {
            continue;
        }
        paragraphs(text, last, r.from, &mut ranges);
        last = r.to;
        if r.kind.is_some() {
            ranges.push(r);
        }
    }
    paragraphs(text, last, text.len(), &mut ranges);
    ranges.sort_by_key(|r| (r.from, std::cmp::Reverse(r.to)));
    ranges
        .into_iter()
        .filter_map(|r| entry(path, text, r))
        .collect()
}
fn entry(path: &str, source: &str, r: Region) -> Option<Entry> {
    let raw = &source[r.from..r.to];
    let text = raw.trim();
    if text.is_empty() {
        return None;
    }
    let from = r.from + raw.len() - raw.trim_start().len();
    let comparable: String = Mapped::tex(text).chars.into_iter().collect();
    let normalized = if comparable.is_empty() {
        text.to_owned()
    } else {
        comparable
    };
    let hash = format!("{:032x}", xxh3_128(normalized.as_bytes()));
    Some(Entry {
        block: Block {
            id: format!("b_{}", Ulid::new()),
            path: path.into(),
            kind: r.kind?,
            range: TextRange {
                from,
                to: from + text.len(),
            },
            hash,
            parent: None,
        },
        text: normalized,
        level: r.level,
    })
}
