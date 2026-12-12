//! Clicks may bridge ordinary leading. Selection votes must stay inside the box.
use leaf_core::geometry::Rect;
use leaf_synctex::Index;
use std::{collections::BTreeSet, path::Path};

fn sheet(records: &str) -> Result<Index, leaf_synctex::Error> {
    // One input unit per PDF point.
    let text = format!("SyncTeX Version:1\nUnit:65781.76\nInput:1:body.tex\n{{1\n{records}\n}}1\n");
    Index::read(
        text.as_bytes(),
        Path::new("."),
        &BTreeSet::from(["body.tex".into()]),
    )
}

fn line(map: &Index, x: f64, y: f64) -> Option<usize> {
    map.backward(1, x, y).map(|s| s.line)
}

#[test]
fn leading_uses_nearer_row_without_creating_selection_votes() -> Result<(), leaf_synctex::Error> {
    let map = sheet("(1,7:20,28:100,8,2\n)\n(1,8:20,45:100,8,2\n)")?;
    assert_eq!(line(&map, 50., 33.), Some(7));
    assert_eq!(line(&map, 50., 34.), Some(8));
    let gap = Rect {
        x: 40.,
        y: 31.,
        width: 40.,
        height: 5.,
    };
    assert!(map.samples(1, gap).is_empty());
    assert!(map.enclosed(1, 50., 33.).is_none());
    Ok(())
}

#[test]
fn line_ends_and_hanging_punctuation_have_bounded_reach() -> Result<(), leaf_synctex::Error> {
    let map = sheet("(1,7:20,28:100,8,2\n)\n(1,8:20,45:100,8,2\nr1,8:120,45:-7,0,0\n)")?;
    assert_eq!(line(&map, 123., 25.), Some(7));
    assert_eq!(line(&map, 126., 25.), None);
    assert_eq!(line(&map, 126., 45.), Some(8));
    assert_eq!(line(&map, 129., 45.), None);
    assert_eq!(line(&map, 14., 45.), None);
    Ok(())
}

#[test]
fn page_and_column_wrappers_do_not_claim_whitespace() -> Result<(), leaf_synctex::Error> {
    let map = sheet(
        "(1,99:20,100:212,80,0\n(1,99:20,100:100,80,0\n[1,99:20,100:100,80,0\n(1,7:20,28:100,8,2\n)\n(1,8:20,45:100,8,2\n)\n(1,9:20,88:100,8,2\n)\n]\n)\n)",
    )?;
    assert_eq!(line(&map, 50., 34.), Some(8));
    assert_eq!(line(&map, 50., 61.), None);
    assert_eq!(line(&map, 126., 24.), None);
    assert_eq!(line(&map, 0., 24.), None);
    Ok(())
}

#[test]
fn tall_objects_do_not_extend_into_the_gap_above_text() -> Result<(), leaf_synctex::Error> {
    let map = sheet("h1,5:20,120:100,100,0\n(1,7:20,148:100,8,2\n)")?;
    assert_eq!(line(&map, 60., 130.), None);
    assert_eq!(line(&map, 60., 137.), Some(7));
    Ok(())
}
