//! Capture the engine defaults for an XDV that carries no paper-size special.
use leaf_tex::{CancelToken, engine::PreviewEngine, live::Live};
use std::{collections::BTreeSet, error::Error, fs};
#[test]
fn xdv_without_paper_special_matches_live_letter_default() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    fs::write(
        root.path().join("main.tex"),
        r"\documentclass{article}\begin{document}Default paper. $x+1$\end{document}",
    )?;
    let mut live = Live::new(root.path(), 72)?;
    let token = CancelToken::default();
    live.update(&[], &token)?;
    let mut candidate = live.candidate(1, &[])?;
    let frame = candidate.compile(&token)?;
    let pdf = candidate
        .freeze_location()?
        .ok_or("capture")?
        .prepare(&BTreeSet::from(["main.tex".into()]), &token)?
        .ok_or("pending")?;
    let p = &frame.pages[0];
    assert_eq!((p.width, p.height), (612., 792.));
    let text = pdf.text(1, p.width, p.height, &token)?;
    assert_eq!((text.width, text.height), (612., 792.));
    let region = leaf_core::geometry::Rect {
        x: 0.,
        y: 0.,
        width: text.width,
        height: text.height,
    };
    assert!(text.extract(region).contains("Default paper."));
    assert!(!pdf.index.forward("main.tex", 1).is_empty());
    assert!(matches!(
        pdf.text(1, 595., 842., &token),
        Err(leaf_tex::location::LocationError::Geometry)
    ));
    Ok(())
}
