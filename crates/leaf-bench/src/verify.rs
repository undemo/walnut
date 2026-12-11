use crate::{
    Edit,
    driver::{Driver, Frame, Page, Response, check_preview},
};
use anyhow::{Context, Result, ensure};
use serde_json::json;
use std::{
    env,
    path::{Path, PathBuf},
};

pub(crate) struct Check<'a> {
    pub(crate) engine: &'a str,
    pub(crate) dpi: u16,
    pub(crate) project: &'a Path,
    pub(crate) output: PathBuf,
    pub(crate) original: String,
    pub(crate) edited: String,
}

impl Check<'_> {
    pub(crate) fn fresh(
        &self,
        edit: &Edit,
        text: &str,
        visible: Option<usize>,
    ) -> Result<(Frame, Vec<String>)> {
        let mut driver = Driver::start(self.engine, self.project, &self.output, self.dpi)?;
        let frame = driver
            .frame(&json!({"op":"open","path":edit.path,"text":text}), visible)?
            .frame;
        let pixels = pixel_hashes(&frame.pages)?;
        if env::var_os("LEAF_BENCH_PIXEL_MANIFEST").is_some() {
            println!("fresh_pixels={}", json!(pixels));
        }
        driver.quit()?;
        Ok((frame, pixels))
    }

    pub(crate) fn verify(&self, edit: &Edit, response: &Response, edited: bool) -> Result<()> {
        let frame = &response.frame;
        let source = if edited { &self.edited } else { &self.original };
        if edited && edit.error {
            let (fresh, prefix) = self.fresh(edit, source, None)?;
            ensure!(
                !fresh.diagnostics.is_empty(),
                "fresh driver accepted invalid source"
            );
            let (mut valid, mut pixels) = self.fresh(edit, &self.original, edit.page)?;
            ensure!(valid.diagnostics.is_empty(), "fresh recovery failed");
            let published: std::collections::BTreeSet<_> = response
                .progress
                .iter()
                .map(|(p, _)| p.index)
                .chain(response.preview.iter().map(|p| p.index))
                .collect();
            for i in published {
                let page = fresh
                    .pages
                    .get(i - 1)
                    .context("published beyond fresh error boundary")?
                    .clone();
                if i == valid.pages.len() + 1 {
                    valid.pages.push(page);
                    pixels.push(prefix[i - 1].clone());
                } else {
                    *valid.pages.get_mut(i - 1).context("hole in mixed frame")? = page;
                    pixels[i - 1].clone_from(&prefix[i - 1]);
                }
            }
            check_preview(response.preview.as_ref(), &valid.pages)?;
            compare_pages(&frame.pages, &valid.pages)?;
            ensure!(
                pixel_hashes(&frame.pages)? == pixels,
                "retained pixels differ"
            );
        } else {
            let (fresh, pixels) = self.fresh(edit, source, edit.page)?;
            ensure!(
                fresh.diagnostics.is_empty(),
                "fresh build failed: {:?}",
                fresh.diagnostics
            );
            check_preview(response.preview.as_ref(), &fresh.pages)?;
            if let Some(preview) = response.preview.as_ref().filter(|p| p.image.is_some()) {
                ensure!(
                    pixel_hashes(std::slice::from_ref(preview))?.first()
                        == pixels.get(preview.index - 1),
                    "published preview pixels differ"
                );
            }
            compare_pages(&frame.pages, &fresh.pages)?;
            ensure!(
                pixel_hashes(&frame.pages)? == pixels,
                "delivered pixels differ"
            );
        }
        if env::var_os("LEAF_BENCH_PAGE_MANIFEST").is_some() {
            println!(
                "page_manifest={}",
                json!({"edited":edited,"diagnostics":frame.diagnostics,
                "pages":frame.pages.iter().map(|p| &p.hash).collect::<Vec<_>>(),
                "published":response.progress.iter().map(|(p,_)| p.index).collect::<Vec<_>>(),
                "changed":frame.changed})
            );
        }
        println!(
            "verify state={} pages={} ok",
            if edited { "edited" } else { "restored" },
            frame.pages.len()
        );
        Ok(())
    }
}

pub(crate) fn pixel_hashes(pages: &[Page]) -> Result<Vec<String>> {
    if pages.is_empty() {
        return Ok(Vec::new());
    }
    let mut cmd = std::process::Command::new("/texpresso/live2/build/leaf-export");
    cmd.arg("--digest");
    for p in pages {
        cmd.arg(
            p.image
                .as_ref()
                .or(p.png.as_ref())
                .context("missing page pixels")?,
        );
    }
    let result = cmd.output()?;
    ensure!(
        result.status.success(),
        "image decode failed: {}",
        String::from_utf8_lossy(&result.stderr)
    );
    let hashes: Vec<_> = std::str::from_utf8(&result.stdout)?
        .lines()
        .map(str::to_owned)
        .collect();
    ensure!(hashes.len() == pages.len(), "incomplete page digests");
    Ok(hashes)
}

pub(crate) fn compare_pages(incremental: &[Page], fresh: &[Page]) -> Result<()> {
    ensure!(
        incremental.len() == fresh.len(),
        "page count mismatch: {} versus {}",
        incremental.len(),
        fresh.len()
    );
    for (cached, new) in incremental.iter().zip(fresh) {
        ensure!(
            cached == new,
            "page mismatch: incremental {cached:?}, fresh {new:?}"
        );
    }
    Ok(())
}
