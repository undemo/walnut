use crate::{Check, Driver, Edit, change, memory, script};
use anyhow::{Context, Result};
use std::{fs, path::Path};

pub(crate) fn replay(
    driver: &mut Driver,
    edit: &Edit,
    check: &Check<'_>,
    fixture: &str,
    pages: usize,
) -> Result<()> {
    let offset = check
        .original
        .find(&edit.before)
        .context("memory edit anchor")?;
    let forward = change(&edit.path, offset, &edit.before, &edit.after);
    let reverse = change(&edit.path, offset, &edit.after, &edit.before);
    let restored = memory::measure(driver.pid(), "edits20", || {
        let mut last = None;
        for _ in 0..10 {
            driver.frame(&forward, edit.page)?;
            last = Some(driver.frame(&reverse, edit.page)?);
        }
        last.context("missing edit pair")
    })?;
    // Re-render the edit before verification: its assets are revision-scoped.
    check.verify(edit, &restored, false)?;
    let updated = driver.frame(&forward, edit.page)?;
    check.verify(edit, &updated, true)?;
    driver.frame(&reverse, edit.page)?;
    let stops = if pages >= 55 {
        vec!["page30", "page55", "page10"]
    } else {
        vec!["last", "page10"]
    };
    for stop in stops {
        let target = script(
            &Path::new("fixtures/edits").join(format!("{stop}.jsonl")),
            fixture,
        )?;
        let src = fs::read_to_string(check.project.join(&target.path))?;
        let index = src.find(&target.before).context("jump edit anchor")?;
        let forward = change(&target.path, index, &target.before, &target.after);
        let reverse = change(&target.path, index, &target.after, &target.before);
        let response = memory::measure(driver.pid(), stop, || driver.frame(&forward, target.page))?;
        let jump = Check {
            engine: check.engine,
            dpi: check.dpi,
            project: check.project,
            output: check.output.clone(),
            edited: src.replacen(&target.before, &target.after, 1),
            original: src,
        };
        jump.verify(&target, &response, true)?;
        let response = driver.frame(&reverse, target.page)?;
        jump.verify(&target, &response, false)?;
    }
    Ok(())
}
