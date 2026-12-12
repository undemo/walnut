//! Compile independent fixture copies, then query the exact artifacts the product retained.
use leaf_core::geometry::Rect;
use leaf_synctex::Index;
use leaf_tex::{
    CancelToken,
    engine::{FullBuild, PreviewEngine},
    live::Live,
    location::LocatedPdf,
};
use std::{collections::BTreeSet, error::Error, path::Path, process::Command};

struct Case {
    fixture: &'static str,
    path: &'static str,
    line: usize,
    page: usize,
    x: f64,
    y: f64,
}
fn check(index: &Index, case: &Case) -> Result<(), Box<dyn Error>> {
    let target = index
        .backward(case.page, case.x, case.y)
        .ok_or("no source hit")?;
    assert_eq!((target.path.as_str(), target.line), (case.path, case.line));
    assert!(
        index
            .forward(case.path, case.line)
            .iter()
            .any(|hit| hit.page == case.page && hit.rect.contains(case.x, case.y))
    );
    Ok(())
}
fn copy_project(case: &Case) -> Result<tempfile::TempDir, Box<dyn Error>> {
    let sample = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../fixtures")
        .join(case.fixture);
    let project = tempfile::tempdir()?;
    assert!(
        Command::new("cp")
            .arg("-a")
            .arg(sample.join("."))
            .arg(project.path())
            .status()?
            .success()
    );
    Ok(project)
}
fn typeset(case: &Case) -> Result<(), Box<dyn Error>> {
    let project = copy_project(case)?;
    let files = BTreeSet::from(["main.tex".into(), case.path.into()]);
    let token = CancelToken::default();
    let build = FullBuild::new(project.path())?.converge(1, true, &token)?;
    let pdf = LocatedPdf::from_fullbuild(
        build.location.ok_or("fallback")?,
        project.path(),
        &files,
        &token,
    )?;
    check(&pdf.index, case)?;
    let mut live = Live::new(project.path(), 72)?;
    live.update(&[], &token)?;
    let mut candidate = live.candidate(1, &build.auxiliary)?;
    let frame = candidate.compile(&token)?;
    let frozen = candidate.freeze_location()?.ok_or("freeze")?;
    let pdf = frozen.prepare(&files, &token)?.ok_or("location pending")?;
    check(&pdf.index, case)?;
    let page = &frame.pages[case.page - 1];
    let text = pdf.text(case.page, page.width, page.height, &token)?;
    let rect = Rect {
        x: case.x - 5.,
        y: case.y - 5.,
        width: 16.,
        height: 16.,
    };
    assert!(!text.extract(rect).trim().is_empty());
    Ok(())
}
#[test]
fn chapter_locations_survive_both_build_paths() -> Result<(), Box<dyn Error>> {
    typeset(&Case {
        fixture: "zh-thesis",
        path: "sections/study4.tex",
        line: 28,
        page: 10,
        x: 245.,
        y: 660.,
    })?;
    typeset(&Case {
        fixture: "en-ieee",
        path: "sections/study1.tex",
        line: 19,
        page: 1,
        x: 80.,
        y: 690.,
    })
}
