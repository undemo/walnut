mod burst;
mod driver;
mod memory;

use anyhow::{Context, Result, bail, ensure};
use driver::{Driver, Frame, Page, Response, check_preview};
use serde::Deserialize;
use serde_json::{Value, json};
use std::{
    env, fs,
    path::{Path, PathBuf},
    time::{Duration, Instant},
};

#[derive(Deserialize)]
struct Edit {
    fixture: String,
    path: String,
    before: String,
    after: String,
    error: bool,
    #[serde(default)]
    must_change: Vec<usize>,
    page: Option<usize>,
}

fn script(path: &Path, fixture: &str) -> Result<Edit> {
    for line in fs::read_to_string(path)?.lines() {
        let edit: Edit = serde_json::from_str(line)?;
        if edit.fixture == fixture {
            return Ok(edit);
        }
    }
    bail!("no {} edit for {fixture}", path.display())
}

fn change(path: &str, offset: usize, from: &str, to: &str) -> Value {
    json!({"op": "change", "path": path, "from": offset, "to": offset + from.len(), "text": to})
}

fn percentile(samples: &[Duration], percent: usize) -> Duration {
    samples[(samples.len() * percent).div_ceil(100) - 1]
}

struct Check<'a> {
    engine: &'a str,
    dpi: u16,
    project: &'a Path,
    output: PathBuf,
    original: String,
    edited: String,
}

impl Check<'_> {
    fn fresh(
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
        driver.quit()?;
        Ok((frame, pixels))
    }

    fn verify(&self, edit: &Edit, response: &Response, edited: bool) -> Result<()> {
        let frame = &response.frame;
        let source = if edited { &self.edited } else { &self.original };
        if edited && edit.error {
            // Invalid source has no page to request from a new session.
            let (fresh, _) = self.fresh(edit, source, None)?;
            ensure!(
                !fresh.diagnostics.is_empty() && fresh.pages.is_empty(),
                "fresh driver accepted invalid source"
            );
            let (valid, pixels) = self.fresh(edit, &self.original, edit.page)?;
            ensure!(valid.diagnostics.is_empty(), "fresh recovery failed");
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
            compare_pages(&frame.pages, &fresh.pages)?;
            ensure!(
                pixel_hashes(&frame.pages)? == pixels,
                "delivered pixels differ"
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

fn pixel_hashes(pages: &[Page]) -> Result<Vec<String>> {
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

fn compare_pages(incremental: &[Page], fresh: &[Page]) -> Result<()> {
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

fn replay(driver: &mut Driver, edit: &Edit, offset: usize, check: &Check<'_>) -> Result<()> {
    let forward = change(&edit.path, offset, &edit.before, &edit.after);
    let reverse = change(&edit.path, offset, &edit.after, &edit.before);
    let mut samples = Vec::new();
    let mut visible_samples = Vec::new();
    for i in 0..22 {
        let request = if i % 2 == 0 || edit.error {
            &forward
        } else {
            &reverse
        };
        let response = driver.frame(request, edit.page)?;
        let frame = &response.frame;
        ensure!(
            frame.diagnostics.is_empty() != edit.error,
            "unexpected diagnostics {:?}",
            frame.diagnostics
        );
        ensure!(
            edit.error || !frame.changed.is_empty(),
            "visible edit produced no PNG"
        );
        ensure!(
            edit.must_change.iter().all(|p| frame.changed.contains(p)),
            "expected {:?}, changed {:?}",
            edit.must_change,
            frame.changed
        );
        if let Some(page) = edit.page {
            ensure!(
                edit.error || frame.changed.contains(&page),
                "anchor page {page} did not change"
            );
        }
        if i >= 2 {
            println!(
                "sample={} ms={:.3} changed={:?} rasterized={:?} diagnostics={} visible_ms={:.3} pair_ms={:.3} early={}",
                i - 1,
                response.elapsed.as_secs_f64() * 1000.,
                frame.changed,
                frame.timings.rasterized,
                frame.diagnostics.len(),
                response.visible_elapsed.as_secs_f64() * 1000.,
                response.pair_elapsed.as_secs_f64() * 1000.,
                response.preview.is_some()
            );
            samples.push(response.elapsed);
            visible_samples.push(response.visible_elapsed);
        }
        if i >= 2 && !frame.timings.trace.is_empty() {
            println!("trace={}", json!(frame.timings.trace));
        }
        if i == 20 {
            memory::sample(driver.pid())?;
            check.verify(edit, &response, true)?;
        }
        let final_frame = if edit.error {
            let repair = driver.frame(&reverse, edit.page)?;
            ensure!(repair.frame.diagnostics.is_empty(), "repair failed");
            repair
        } else {
            response
        };
        if i == 21 {
            check.verify(edit, &final_frame, false)?;
        }
    }
    samples.sort_unstable();
    visible_samples.sort_unstable();
    println!(
        "p50_ms={:.3} p95_ms={:.3} visible_p50_ms={:.3} visible_p95_ms={:.3}",
        percentile(&samples, 50).as_secs_f64() * 1000.,
        percentile(&samples, 95).as_secs_f64() * 1000.,
        percentile(&visible_samples, 50).as_secs_f64() * 1000.,
        percentile(&visible_samples, 95).as_secs_f64() * 1000.
    );
    Ok(())
}

fn main() -> Result<()> {
    let args: Vec<String> = env::args().skip(1).collect();
    let burst = args.iter().any(|s| s == "--burst");
    let args: Vec<_> = args.into_iter().filter(|s| s != "--burst").collect();
    let (positional, dpi) = match args.as_slice() {
        [rest @ .., flag, value] if flag == "--dpi" => (rest, value.parse::<u16>()?),
        all => (all, 72),
    };
    ensure!(matches!(dpi, 72 | 144), "dpi must be 72 or 144");
    let [engine, project, script_path] = positional else {
        bail!("usage: leaf-bench ENGINE PROJECT EDIT.jsonl|--first");
    };
    ensure!(
        dpi == 72 || engine == "live2",
        "baseline engines require 72 dpi"
    );
    let project = Path::new(project);
    let fixture = project
        .file_name()
        .and_then(|v| v.to_str())
        .context("fixture name")?;
    let temp = tempfile::tempdir()?;
    let output = temp.path().join("pages");
    let open = json!({"op": "open", "path": "main.tex", "text": fs::read_to_string(project.join("main.tex"))?});
    let edit = (script_path != "--first")
        .then(|| script(Path::new(script_path), fixture))
        .transpose()?;
    let start = Instant::now();
    let mut driver = Driver::start(engine, project, &output, dpi)?;
    let frame = driver
        .frame(&open, edit.as_ref().and_then(|e| e.page))?
        .frame;
    ensure!(
        frame.diagnostics.is_empty() && !frame.pages.is_empty(),
        "open failed: {:?}",
        frame.diagnostics
    );
    println!(
        "first_ms={:.3} pages={}",
        start.elapsed().as_secs_f64() * 1000.,
        frame.pages.len()
    );
    if let Some(edit) = edit {
        if let Some(page) = edit.page {
            println!("anchor={:?} path={} page={page}", edit.before, edit.path);
        }
        let source = fs::read_to_string(project.join(&edit.path))?;
        let offset = source.find(&edit.before).context("missing edit anchor")?;
        ensure!(
            source.matches(&edit.before).count() == 1,
            "ambiguous edit anchor"
        );
        let check = Check {
            engine,
            dpi,
            project,
            output: output.join("verify"),
            edited: source.replacen(&edit.before, &edit.after, 1),
            original: source,
        };
        if burst {
            burst::replay(&mut driver, &edit, offset, &check)?;
        } else {
            replay(&mut driver, &edit, offset, &check)?;
        }
    }
    driver.quit()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_comparison_rejects_stale_or_missing_pages() {
        let pages = |hash: &str| [Page::preview(1, hash.to_owned())];
        assert!(compare_pages(&pages("a"), &pages("a")).is_ok());
        assert!(compare_pages(&pages("a"), &pages("b")).is_err());
        assert!(compare_pages(&[], &pages("a")).is_err());
    }

    #[test]
    fn early_page_must_match_ordinal_and_hash() {
        let early = Page::preview(2, "before".into());
        let pages = [
            Page::preview(1, "before".into()),
            Page::preview(2, "after".into()),
        ];
        assert!(check_preview(Some(&early), &pages).is_err());
        assert!(check_preview(Some(&pages[1]), &pages).is_ok());
        assert!(check_preview(None, &pages).is_ok());
    }

    #[test]
    fn nearest_rank_for_twenty_edits() {
        let samples: Vec<_> = (1..=20).map(Duration::from_millis).collect();
        assert_eq!(percentile(&samples, 50), Duration::from_millis(10));
        assert_eq!(percentile(&samples, 95), Duration::from_millis(19));
    }

    #[test]
    fn ranges_count_source_bytes() {
        let text = "河岸 A 组";
        let offset = text.find('岸').unwrap();
        let edit = change("p.tex", offset, "岸 A", "边 B");
        assert_eq!(
            (edit["from"].as_u64(), edit["to"].as_u64()),
            (Some(3), Some(8))
        );
    }
}
