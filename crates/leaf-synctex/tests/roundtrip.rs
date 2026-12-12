#![allow(clippy::unwrap_used)]
//! Complete sheets from the two phase-zero typesettings. Absolute full-build
//! inputs retain their original source mirror to exercise path resolution.
use leaf_synctex::Index;
use std::{collections::BTreeSet, path::Path};

fn roundtrip(data: &[u8], fixture: &str, path: &str, line: usize, page: usize, point: (f64, f64)) {
    let root = format!("/cache/probe-{fixture}");
    let paths = BTreeSet::from(["main.tex".into(), path.to_owned()]);
    let map = Index::read(data, Path::new(&root), &paths).unwrap();
    let hits = map.forward(path, line);
    let (x, y) = point;
    assert!(
        hits.iter().any(|h| h.page == page && h.rect.contains(x, y)),
        "{hits:?}"
    );
    let s = map.backward(page, x, y).unwrap();
    assert_eq!((s.path.as_str(), s.line), (path, line));
    assert!(map.backward(page, 0., 0.).is_none());
    assert!(map.forward("absent.tex", line).is_empty());
}

#[test]
fn live_sheets() {
    roundtrip(
        include_bytes!("data/zh-thesis-live.gz"),
        "zh-thesis",
        "sections/study4.tex",
        28,
        10,
        (245., 660.),
    );
    roundtrip(
        include_bytes!("data/en-ieee-live.gz"),
        "en-ieee",
        "sections/study1.tex",
        19,
        1,
        (80., 690.),
    );
}

#[test]
fn full_sheets() {
    roundtrip(
        include_bytes!("data/zh-thesis-full.gz"),
        "zh-thesis",
        "sections/study4.tex",
        28,
        10,
        (245., 660.),
    );
    roundtrip(
        include_bytes!("data/en-ieee-full.gz"),
        "en-ieee",
        "sections/study1.tex",
        19,
        1,
        (80., 690.),
    );
}

#[test]
fn truncated_and_misnumbered_sheets_are_rejected() {
    let paths = BTreeSet::new();
    for text in [
        "SyncTeX Version:1\n{1\n",
        "SyncTeX Version:1\n{1\n}2\n",
        "SyncTeX Version:1\n{1\n[1,1:0,0:1,1,0\n}1\n",
    ] {
        assert!(Index::read(text.as_bytes(), Path::new("."), &paths).is_err());
    }
}

#[test]
fn repeated_inputs_keep_shipout_order_across_columns() {
    let records = "SyncTeX Version:1\nInput:1:part.tex\nInput:2:part.tex\n{1\n(1,6:65536,327680:65536,65536,0\n)\n(2,6:196608,131072:65536,65536,0\n)\n}1\n";
    let map = Index::read(
        records.as_bytes(),
        Path::new("."),
        &BTreeSet::from(["part.tex".into()]),
    )
    .unwrap();
    let hits = map.forward("part.tex", 6);
    assert_eq!(hits.len(), 2);
    assert!(hits[0].rect.y > hits[1].rect.y);
}

#[test]
fn single_sheet_lookup_keeps_earlier_input_declarations() {
    let bytes = b"SyncTeX Version:1\n{1\nInput:7:part.tex\n}1\n{2\n(7,8:65536,327680:65536,65536,0\n)\n}2\n";
    let root = Path::new(".");
    let paths = BTreeSet::from(["part.tex".into()]);
    let full = Index::read(bytes, root, &paths).unwrap();
    let page = Index::read_plain(bytes, root, &paths, Some(2)).unwrap();
    assert!(!page.has_page(1));
    assert!(page.has_page(2));
    let hit = full.forward("part.tex", 8)[0];
    let (x, y) = (
        hit.rect.x + hit.rect.width / 2.,
        hit.rect.y + hit.rect.height / 2.,
    );
    assert_eq!(page.backward(2, x, y), full.backward(2, x, y));
    assert!(Index::read_plain(bytes, root, &paths, Some(3)).is_err());
}

#[test]
fn focused_forward_matches_the_full_index_with_repeated_inputs_and_late_declarations() {
    let bytes = b"SyncTeX Version:1\n{1\n(02,008,4:65536,327680:65536,65536,0\n)\n}1\nInput:2:part.tex\nInput:3:other.tex\n{2\n(3,8:65536,327680:65536,65536,0\n)\n}2\nInput:7:part.tex\n{3\n(7,8:65536,327680:65536,65536,0\n)\n}3\n";
    let root = Path::new(".");
    let full = Index::read(
        bytes,
        root,
        &BTreeSet::from(["part.tex".into(), "other.tex".into()]),
    )
    .unwrap();
    let focused = Index::read_lines(bytes, root, "part.tex", &BTreeSet::from([8])).unwrap();
    assert_eq!(focused.forward("part.tex", 8), full.forward("part.tex", 8));
    assert_eq!(focused.forward("part.tex", 8).len(), 2);
    assert!(!focused.has_page(2));
    let absent = Index::read_lines(bytes, root, "part.tex", &BTreeSet::from([99])).unwrap();
    assert!(absent.forward("part.tex", 99).is_empty());
}
