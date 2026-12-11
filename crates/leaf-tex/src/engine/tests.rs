use super::*;

fn paper(root: &Path, title: &str) -> Result<(), std::io::Error> {
    fs::write(
        root.join("main.tex"),
        format!(
            "\\documentclass{{article}}\\begin{{document}}\n{title}\\newpage\nSecond page.\\end{{document}}\n"
        ),
    )
}

#[test]
fn evicts_replaced_pages_and_keeps_last_success_on_error() -> Result<(), TexError> {
    let project = tempfile::tempdir()?;
    paper(project.path(), "First page.")?;
    let mut engine = FullBuild::new(project.path())?;
    let cancel = CancelToken::default();
    let first = engine.update(&[], &cancel)?;
    assert_eq!(first.pages.len(), 2);
    let replaced = &first.pages[0].hash;
    let unchanged = &first.pages[1].hash;
    for scale in [1.0, 2.0] {
        engine.render_page(replaced, scale)?;
    }
    let image = engine.render_page(unchanged, 1.0)?;
    let old_pdf = engine.pdf.as_ref().map(|dir| dir.path().to_owned());
    paper(project.path(), "Edited page.")?;
    let second = engine.update(&[], &cancel)?;
    assert!(second.diagnostics.is_empty());
    assert_eq!(second.pages[1].hash, *unchanged);
    assert_ne!(second.pages[0].hash, *replaced);
    assert!(old_pdf.is_some_and(|dir| !dir.exists()));
    assert!(matches!(
        engine.render_page(replaced, 1.0),
        Err(TexError::PageUnavailable)
    ));
    assert_eq!(fs::read_dir(engine.images.path())?.count(), 1);
    assert_eq!(engine.render_page(unchanged, 1.0)?, image);
    paper(project.path(), r"\undefinedControlSequence")?;
    let failed = engine.update(&[], &cancel)?;
    assert!(failed.diagnostics.iter().any(|d| d.severity == "error"));
    assert_eq!(failed.pages[0].hash, second.pages[0].hash);
    assert!(!engine.render_page(&second.pages[0].hash, 2.0)?.is_empty());
    assert!(!engine.render_page(unchanged, 2.0)?.is_empty());
    Ok(())
}
