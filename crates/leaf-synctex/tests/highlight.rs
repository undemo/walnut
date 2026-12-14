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

#[test]
fn reduced_graphics_keep_the_display_box_not_the_unscaled_inner_image() -> Result<(), Error> {
    let bytes = b"SyncTeX Version:1\nUnit:65781.76\nInput:1:main.tex
Input:2:main.abs
Input:3:main.bbl
{1
(1,4:10,150:200,100,0
(1,4:10,150:0,900,0
(1,4:10,150:1800,900,0
)
)
)
(2,2:10,188:200,10,0
)
(3,2:10,205:200,10,0
)
}1
";
    let map = Index::read(bytes, Path::new("."), &BTreeSet::from(["main.tex".into()]))?;
    let hits = map.highlights("main.tex", &BTreeSet::from([4]));
    assert_eq!(hits.len(), 1);
    assert!(hits[0].rect.contains(50., 90.) && hits[0].rect.y > 49.);
    assert!(map.backward(1, 50., 10.).is_none());
    for file in ["main.abs", "main.bbl"] {
        assert_eq!(map.highlights(file, &BTreeSet::new()).len(), 1);
    }
    assert!(map.backward(1, 50., 183.).is_none());
    Ok(())
}

#[test]
fn repeated_shipout_header_does_not_precede_the_real_paragraph() -> Result<(), Error> {
    let bytes = b"SyncTeX Version:1\nUnit:65781.76\nInput:1:main.tex
{1
[1,106:10,800:500,800,0
(1,106:10,40:500,8,2
(1,106:10,40:500,8,2
[1,106:10,40:500,8,2
(1,106:10,39:500,7,3
)
]
)
)
]
}1
{2
(1,107:10,90:500,8,2
x1,106:200,90
)
}2
";
    let map = Index::read(bytes, Path::new("."), &BTreeSet::from(["main.tex".into()]))?;
    let hits = map.highlights("main.tex", &BTreeSet::from([106]));
    assert_eq!(hits.len(), 1);
    assert_eq!(hits[0].page, 2);
    Ok(())
}
