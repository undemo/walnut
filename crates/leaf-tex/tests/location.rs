//! Request location data through both product engines on a private project copy.
use leaf_tex::{
    CancelToken,
    engine::{FullBuild, PreviewEngine},
    live::Live,
    location::LocatedPdf,
};
use std::{collections::BTreeSet, error::Error, fs};

fn project() -> Result<tempfile::TempDir, Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    fs::write(
        root.path().join("main.tex"),
        r"\documentclass{article}\usepackage[a4paper]{geometry}\begin{document}\input{child}\end{document}",
    )?;
    fs::write(
        root.path().join("child.tex"),
        "First.\n\nCalibration river.\n",
    )?;
    Ok(root)
}
#[test]
fn both_engines_keep_same_source_location_artifacts() -> Result<(), Box<dyn Error>> {
    let root = project()?;
    let token = CancelToken::default();
    let files = BTreeSet::from(["main.tex".into(), "child.tex".into()]);
    let mut live = Live::new(root.path(), 72)?;
    let frame = live.update(&[], &token)?;
    let page = frame.pages.first().ok_or("missing live page")?;
    concurrent_reads(&live, &page.hash, &files, &token)?;
    let mut build = FullBuild::new(root.path())?;
    let full = build
        .converge(1, true, &token)?
        .location
        .ok_or("missing fallback")?;
    let locator = LocatedPdf::from_fullbuild(full, root.path(), &files, &token)?;
    assert!(!locator.index.forward("child.tex", 3).is_empty());
    let mut candidate = live.candidate(1, &[])?;
    let frame = candidate.compile(&token)?;
    let lease = candidate.freeze_location()?.ok_or("missing freeze")?;
    let pdf = lease
        .prepare(&files, &token)?
        .ok_or("missing captured map")?;
    drop(candidate);
    let page = &frame.pages[0];
    let text = pdf
        .text(1, page.width, page.height, &token)
        .map_err(|e| format!("published {} x {}: {e}", page.width, page.height))?;
    let all = leaf_core::geometry::Rect {
        x: 0.,
        y: 0.,
        width: text.width,
        height: text.height,
    };
    assert!(text.extract(all).contains("Calibration river."));
    Ok(())
}

#[test]
fn full_build_with_ec_typewriter_without_cm_super() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    fs::write(
        root.path().join("main.tex"),
        r"\documentclass{article}
\usepackage[T1]{fontenc}
\begin{document}
{\footnotesize\texttt{Correspondence}}
\end{document}",
    )?;
    let token = CancelToken::default();
    let result = FullBuild::new(root.path())?.converge(1, false, &token)?;
    for note in &result.frame.diagnostics {
        if note.severity == "error" {
            return Err(note.raw.clone().into());
        }
    }
    assert!(result.read_pdf()?.starts_with(b"%PDF-"));
    assert!(!result.synctex.is_empty());
    Ok(())
}

#[test]
fn frozen_location_with_ec_typewriter_without_cm_super() -> Result<(), Box<dyn Error>> {
    let root = tempfile::tempdir()?;
    fs::write(
        root.path().join("main.tex"),
        r"\documentclass{article}
\usepackage[T1]{fontenc}
\begin{document}
{\footnotesize\ttfamily Correspondence}
\end{document}",
    )?;
    let token = CancelToken::default();
    let mut live = Live::new(root.path(), 72)?;
    live.update(&[], &token)?;
    let mut candidate = live.candidate(1, &[])?;
    candidate.compile(&token)?;
    let pdf = candidate
        .freeze_location()?
        .ok_or("missing freeze")?
        .prepare(&BTreeSet::from(["main.tex".into()]), &token)?
        .ok_or("missing locator")?;
    let hits = pdf.index.forward("main.tex", 4);
    let hit = hits.first().ok_or("missing forward hit")?;
    let r = hit.rect;
    let source = pdf
        .index
        .backward(hit.page, r.x + r.width / 2., r.y + r.height / 2.)
        .ok_or("missing backward hit")?;
    assert_eq!((source.path.as_str(), source.line), ("main.tex", 4));
    Ok(())
}

fn concurrent_reads(
    live: &Live,
    hash: &str,
    files: &BTreeSet<String>,
    token: &CancelToken,
) -> Result<(), Box<dyn Error>> {
    assert!(live.location_map(1, Some((1, "wrong")), false)?.is_none());
    let query = live
        .location_map(1, Some((1, hash)), false)?
        .ok_or("missing request")?;
    let forward = live
        .location_map(1, None, false)?
        .ok_or("missing forward request")?;
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(1);
    let (both, _) = forward
        .verified_index(files, token, deadline, None)?
        .ok_or("missing forward map")?;
    assert!(!both.forward("child.tex", 3).is_empty());
    let (map, _) = query
        .verified_index(files, token, deadline, None)?
        .ok_or("missing live map")?;
    assert!(!map.forward("child.tex", 3).is_empty());
    Ok(())
}

#[test]
fn reused_pixels_have_current_lines_before_the_terminal_frame() -> Result<(), Box<dyn Error>> {
    use std::time::{Duration, Instant};
    let dir = project()?;
    let mut live = Live::new(dir.path(), 72)?;
    let token = CancelToken::default();
    let first = live.update(&[], &token)?;
    let old_hash = &first.pages[0].hash;
    let path = "child.tex".to_string();
    let text = fs::read_to_string(dir.path().join(&path))?;
    live.submit_inputs(
        2,
        &[],
        &[(path.clone(), format!("% comment\n{text}"))],
        &[],
        1,
    )?;
    assert_eq!(&visible_hash(&mut live)?, old_hash);
    let files = BTreeSet::from([path.clone(), "main.tex".into()]);
    let deadline = Instant::now() + Duration::from_secs(2);
    let map = live
        .location_map(2, Some((1, old_hash)), false)?
        .ok_or("no request")?;
    let (index, hashes) = map
        .verified_index(&files, &token, deadline, None)?
        .ok_or("missing current records")?;
    assert_eq!(hashes.get(&1), Some(old_hash));
    assert!(!index.forward(&path, 4).is_empty());
    Ok(())
}

fn visible_hash(live: &mut Live) -> Result<String, Box<dyn Error>> {
    use leaf_tex::live::LiveEvent;
    use std::time::Duration;
    loop {
        match live
            .poll(Duration::from_secs(5))?
            .ok_or("no visible page")?
        {
            LiveEvent::Page {
                visible: true,
                page,
                ..
            } => return Ok(page.page.hash),
            LiveEvent::Frame { .. } => return Err("missing progressive page".into()),
            _ => {}
        }
    }
}
