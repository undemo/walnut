#![allow(clippy::unwrap_used)]
use leaf_blocks::{
    Document,
    history::{
        Change::{self, *},
        Difference, Version, compare,
    },
};
use leaf_core::TextRange;

fn edit(old: &str, from: usize, to: usize, insert: &str) -> Vec<Difference> {
    let mut doc = Document::open("s.tex", old.into(), &[]).unwrap();
    let before = doc.entries().to_vec();
    doc.replace(TextRange { from, to }, insert).unwrap();
    compare(
        "s.tex",
        Version {
            source: old,
            entries: Some(&before),
        },
        Version {
            source: doc.source(),
            entries: Some(doc.entries()),
        },
    )
    .unwrap()
}

fn changes(items: &[Difference]) -> Vec<Change> {
    items.iter().map(|d| d.change).collect()
}

#[test]
fn ordinary_edits() {
    assert!(edit("Alpha", 0, 0, "").is_empty());
    assert_eq!(changes(&edit("Alpha", 1, 3, "xx")), [Modified]);
    assert_eq!(changes(&edit("Alpha", 0, 0, "Other\n\n")), [Added]);
    assert_eq!(changes(&edit("Alpha\n\nBeta", 0, 7, "")), [Deleted]);
    let d = edit("文😀\n\n词", 9, 12, "字");
    assert_eq!(d[0].before.as_ref().unwrap().block.range.from, 9);
    assert_eq!(d[0].after.as_ref().unwrap().text, "字");
}

#[test]
fn split_merge_and_move() {
    let split = edit("Alpha Beta", 5, 6, "\n\n");
    assert_eq!(changes(&split), [Modified, Added]);
    assert_eq!(split[0].after.as_ref().unwrap().text, "Alpha");
    let merge = edit("A\n\nLonger", 1, 3, " ");
    assert_eq!(changes(&merge), [Modified, Deleted]);
    assert_eq!(merge[0].before.as_ref().unwrap().text, "Longer");
    let moved = edit("Alpha\n\nBeta", 0, 11, "Beta\n\nAlpha");
    assert_eq!(changes(&moved), [Modified]);
    assert!(moved[0].moved);
}

#[test]
fn without_catalog_or_with_repeated_text() {
    let v = |source| Version {
        source,
        entries: None,
    };
    let result = compare("s.tex", v("Alpha Beta"), v("Alpha beta")).unwrap();
    assert_eq!(changes(&result), [Modified]);
    let repeated = edit("Repeated\n\nRepeated", 11, 12, "X");
    assert_eq!(changes(&repeated), [Modified]);
    assert_eq!(repeated[0].before.as_ref().unwrap().block.range.from, 10);
}
#[test]
fn restore_only_the_inheriting_piece() {
    use leaf_blocks::history::restore;
    let split = edit("Alpha Beta", 5, 6, "\n\n");
    let id = &split[0].before.as_ref().unwrap().block.id;
    assert_eq!(
        restore("Alpha\n\nBeta", &split, id).as_deref(),
        Some("Alpha Beta\n\nBeta")
    );
    let deleted = edit("Alpha\n\nBeta", 0, 7, "");
    let gone = &deleted[0].before.as_ref().unwrap().block.id;
    assert_eq!(restore("Beta", &deleted, gone), None);
    let duplicate = edit("Alpha Beta", 5, 6, "\n\n");
    let mut both = split;
    let repeated = both[0].restore_id.clone().unwrap();
    let mut other = duplicate.into_iter().next().unwrap();
    other.restore_id = Some(repeated.clone());
    both.push(other);
    assert_eq!(restore("Alpha\n\nBeta", &both, &repeated), None);
}
