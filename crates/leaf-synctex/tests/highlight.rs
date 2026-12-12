//! Frozen single sheets and a small multi-page map exercise forward highlights.
use leaf_synctex::{Error, Index};
use std::{collections::BTreeSet, path::Path};

#[test]
fn ieee_columns_follow_shipout_order_and_exclude_wrappers() -> Result<(), Error> {
    let path = "sections/study1.tex";
    let map = Index::read(
        include_bytes!("data/en-ieee-live.gz"),
        Path::new("."),
        &BTreeSet::from([path.into()]),
    )?;
    let hits = map.highlights(path, &BTreeSet::from([19]));
    assert_eq!(hits.len(), 2);
    let (left, right) = (hits[0].rect, hits[1].rect);
    assert!(left.contains(80., 690.) && left.height > 44.);
    assert!(right.contains(350., 140.) && right.height > 66.);
    assert!(left.x + left.width < right.x && left.y > right.y);
    Ok(())
}

#[test]
fn equation_includes_inline_accents_and_number_without_preceding_prose() -> Result<(), Error> {
    let path = "sections/study1.tex";
    let map = Index::read(
        include_bytes!("data/en-ieee-live.gz"),
        Path::new("."),
        &BTreeSet::from([path.into()]),
    )?;
    let hits = map.highlights(path, &BTreeSet::from([11, 12, 13]));
    assert_eq!(hits.len(), 1);
    let r = hits[0].rect;
    assert!(r.contains(115., 500.) && r.contains(293., 500.));
    assert!(r.y > 490. && r.height < 15.);
    Ok(())
}

#[test]
fn short_last_row_and_adjacent_paragraphs_form_one_highlight() -> Result<(), Error> {
    let path = "sections/study4.tex";
    let map = Index::read(
        include_bytes!("data/zh-thesis-live.gz"),
        Path::new("."),
        &BTreeSet::from([path.into()]),
    )?;
    let hits = map.highlights(path, &BTreeSet::from([26, 28]));
    assert_eq!(hits.len(), 1);
    let r = hits[0].rect;
    assert!(r.contains(245., 561.) && r.contains(245., 740.));
    assert!(r.height < 182.);
    Ok(())
}

#[test]
fn live_range_spans_source_lines_and_pages_but_not_a_large_gap() -> Result<(), Error> {
    let bytes = b"SyncTeX Version:1\nUnit:65781.76\nInput:1:body.tex
{1
(1,2:10,70:100,8,2
)
(1,3:10,86:100,8,2
)
}1
{2
(1,4:10,20:100,8,2
)
(1,4:10,60:100,8,2
)
}2
";
    let lines = BTreeSet::from([2, 3, 4]);
    let map = Index::read_lines(bytes, Path::new("."), "body.tex", &lines)?;
    let hits = map.highlights("body.tex", &lines);
    assert_eq!(hits.iter().map(|h| h.page).collect::<Vec<_>>(), [1, 2, 2]);
    assert!(hits[0].rect.contains(50., 64.) && hits[0].rect.contains(50., 86.));
    assert!(hits.iter().all(|h| !h.rect.contains(50., 40.)));
    Ok(())
}
