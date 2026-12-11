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
    let mut engine = FullBuild::at_density(project.path(), 144)?;
    let cancel = CancelToken::default();
    let first = engine.update(&[], &cancel)?;
    assert_eq!(first.pages.len(), 2);
    let replaced = &first.pages[0].hash;
    let unchanged = &first.pages[1].hash;
    for scale in [1.0, 2.0] {
        engine.render_page(replaced, scale)?;
    }
    let image = engine.render_page(unchanged, 1.0)?;
    paper(project.path(), "Edited page.")?;
    let second = engine.update(&[], &cancel)?;
    assert!(second.diagnostics.is_empty());
    assert_eq!(second.pages[1].hash, *unchanged);
    assert_ne!(second.pages[0].hash, *replaced);
    assert!(!engine.images.path().join(replaced).exists());
    assert!(matches!(
        engine.render_page(replaced, 1.0),
        Err(TexError::PageUnavailable)
    ));
    assert_eq!(fs::read_dir(engine.images.path())?.count(), 2);
    assert_eq!(engine.render_page(unchanged, 1.0)?, image);
    paper(project.path(), r"\undefinedControlSequence")?;
    let failed = engine.update(&[], &cancel)?;
    assert!(failed.diagnostics.iter().any(|d| d.severity == "error"));
    assert_eq!(failed.pages[0].hash, second.pages[0].hash);
    assert!(!engine.render_page(&second.pages[0].hash, 2.0)?.is_empty());
    assert!(!engine.render_page(unchanged, 2.0)?.is_empty());
    Ok(())
}

#[test]
fn full_build_key_covers_native_two_x_pixels() -> Result<(), TexError> {
    let project = tempfile::tempdir()?;
    paper(project.path(), "Dense type.")?;
    let mut engine = FullBuild::at_density(project.path(), 144)?;
    let frame = engine.update(&[], &CancelToken::default())?;
    let bytes = engine.render_page(&frame.pages[0].hash, 2.0)?;
    let rgb = image::load_from_memory(&bytes)
        .map_err(|e| TexError::Render(e.to_string()))?
        .into_rgb8();
    let mut key = xxhash_rust::xxh3::Xxh3::new();
    key.update(&rgb.width().to_be_bytes());
    key.update(&rgb.height().to_be_bytes());
    key.update(rgb.as_raw());
    assert_eq!(frame.pages[0].hash, format!("{:032x}", key.digest128()));
    Ok(())
}
