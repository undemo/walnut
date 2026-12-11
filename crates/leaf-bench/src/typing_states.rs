use crate::{Check, Driver, Edit, change, compare_pages, memory, pixel_hashes};
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::collections::BTreeSet;

pub(crate) fn replay(
    driver: &mut Driver,
    edit: &Edit,
    offset: usize,
    check: &Check<'_>,
) -> Result<()> {
    let page = edit.page.context("typing states need a visible page")?;
    let anchor = offset + edit.before.len();
    for (command, surround, prefix) in [("\\frac{a}{b}", "\\(\\)", 2), ("\\textbf{word}", " ", 1)] {
        let mut source = check.original.clone();
        source.insert_str(anchor, surround);
        let init = driver.frame(&change(&edit.path, anchor, "", surround), Some(page))?;
        let (base, mut last_good) = check.fresh(edit, &source, Some(page))?;
        compare_pages(&init.frame.pages, &base.pages)?;
        let mut last_pages = base.pages;
        let mut valid = false;
        for (i, byte) in command.bytes().enumerate() {
            let cursor = anchor + prefix + i;
            let ch = char::from(byte);
            source.insert(cursor, ch);
            let response =
                driver.frame(&change(&edit.path, cursor, "", &ch.to_string()), Some(page))?;
            let (fresh, pixels) = check.fresh(edit, &source, None)?;
            valid = fresh.diagnostics.is_empty();
            ensure!(
                valid == response.frame.diagnostics.is_empty(),
                "diagnostic differs from fresh"
            );
            let shown = pixel_hashes(&response.frame.pages)?;
            let observed = response
                .progress
                .iter()
                .map(|(p, _)| p)
                .chain(response.preview.iter());
            let mut different = BTreeSet::new();
            let mut transient = false;
            for p in observed {
                if last_pages.get(p.index - 1) != Some(p) {
                    different.insert(p.index);
                }
                transient |= response.frame.pages.get(p.index - 1) != Some(p);
            }
            different.extend(&response.frame.changed);
            if valid {
                compare_pages(&response.frame.pages, &fresh.pages)?;
                ensure!(
                    shown == pixels,
                    "valid typing state differs from fresh pixels"
                );
                last_good = pixels;
                last_pages = fresh.pages;
            } else {
                ensure!(
                    shown == last_good,
                    "invalid state replaced last good pixels"
                );
                ensure!(
                    different.is_empty() && !transient,
                    "invalid typing state published provisional pixels"
                );
            }
            println!(
                "typing_state={}",
                json!({"prefix":&command[..=i],"valid":valid,"diagnostics":response.frame.diagnostics.len(),
                "shown":if valid {"fresh"} else {"last_good"}, "partial_delivered":transient,
                "different_pages":different, "first_ms":response.visible_elapsed.as_secs_f64()*1000.,
                "frame_ms":response.elapsed.as_secs_f64()*1000.})
            );
            if i + 1 == command.len() {
                memory::sample(driver.pid(), &response.frame.pages)?;
            }
        }
        ensure!(valid, "completed construct did not recover");
        let end = anchor + surround.len() + command.len();
        let restore = driver.frame(
            &change(&edit.path, anchor, &source[anchor..end], ""),
            Some(page),
        )?;
        check.verify(edit, &restore, false)?;
    }
    Ok(())
}
