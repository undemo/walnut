#![allow(clippy::expect_used)]
use super::*;
use crate::{TexError, engine::PreviewEngine};
use leaf_core::TextRange;
#[cfg(unix)]
use rustix::process::{Pid, Signal, kill_process_group};
use std::{fs, path::PathBuf};
use tempfile::TempDir;

static ENGINE_TEST: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn exclusive() -> std::sync::MutexGuard<'static, ()> {
    ENGINE_TEST
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

fn replace(path: &str, source: &str, before: &str, after: &str) -> FileChange {
    let anchor = source.find("H22cA").unwrap_or(0);
    let from = source[anchor.saturating_sub(8)..]
        .find(before)
        .expect("fixture marker")
        + anchor.saturating_sub(8);
    FileChange {
        path: path.into(),
        range: TextRange {
            from,
            to: from + before.len(),
        },
        insert: after.into(),
    }
}
fn small() -> Result<TempDir, TexError> {
    let root = tempfile::tempdir()?;
    fs::write(
        root.path().join("main.tex"),
        r"\documentclass{article}\begin{document}\input{body}\newpage Tail.\end{document}",
    )?;
    fs::write(root.path().join("body.tex"), "Original.")?;
    Ok(root)
}
fn finish(s: &mut Live) -> Result<PreviewFrame, TexError> {
    s.finish(&CancelToken::default(), &mut |_| {})
}
fn hashes(f: &PreviewFrame) -> Vec<&str> {
    f.pages.iter().map(|p| p.hash.as_str()).collect()
}
fn zh() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("../../fixtures/zh-thesis")
}

#[test]
fn superseded_revision_cannot_publish_and_external_changes_use_latest_files() -> Result<(), TexError>
{
    let _guard = exclusive();
    let root = small()?;
    let mut s = Live::new(root.path(), 72)?;
    let first = s.update(&[], &CancelToken::default())?;
    s.submit(
        2,
        &[replace("body.tex", "Original.", "Original", "Edited")],
        &[],
        1,
    )?;
    let token = CancelToken::default();
    token.cancel();
    assert!(matches!(
        s.finish(&token, &mut |_| {}),
        Err(TexError::Cancelled)
    ));
    assert!(s.submit(2, &[], &[], 1).is_err());
    s.submit(
        3,
        &[replace("body.tex", "Edited.", "Edited", "Newest")],
        &[],
        1,
    )?;
    let latest = s.finish(&CancelToken::default(), &mut |e| {
        if let LiveEvent::Page { revision, .. } = e {
            assert_eq!(*revision, 3);
        }
    })?;
    fs::write(root.path().join("body.tex"), "Newest.")?;
    let fresh = Live::new(root.path(), 72)?.update(&[], &CancelToken::default())?;
    assert_eq!(hashes(&latest), hashes(&fresh));
    let pid = s.process.as_ref().expect("active").pid();
    fs::write(root.path().join("body.tex"), "Original.")?;
    s.submit(4, &[], &["body.tex".into()], 1)?;
    assert_eq!(hashes(&first), hashes(&finish(&mut s)?));
    assert_eq!(pid, s.process.as_ref().expect("active").pid());
    Ok(())
}

#[cfg(windows)]
#[test]
fn windows_reuses_a_checkpoint_across_repeated_edits() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let mut live = Live::new(root.path(), 72)?;
    let initial = live.update(&[], &CancelToken::default())?;
    let mut hashes = vec![initial.pages[0].hash.clone()];
    for (revision, text) in [(2, "Edited."), (3, "Original."), (4, "Edited.")] {
        live.set_source(revision, "body.tex", text, 1, None)?;
        let mut resumed = false;
        let frame = live.finish(&CancelToken::default(), &mut |event| {
            if let LiveEvent::Frame { trace, .. } = event {
                resumed = trace.iter().any(|entry| {
                    entry[0] == "leaf-rollback" && entry[3].as_u64().is_some_and(|n| n > 0)
                });
            }
        })?;
        assert!(resumed);
        hashes.push(frame.pages[0].hash.clone());
    }
    assert_ne!(hashes[0], hashes[1]);
    assert_eq!(hashes[0], hashes[2]);
    assert_eq!(hashes[1], hashes[3]);
    Ok(())
}

#[cfg(unix)]
#[test]
fn process_crash_restarts_from_latest_mirror_and_releases_exports() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let mut s = Live::new(root.path(), 72)?;
    let initial = s.update(&[], &CancelToken::default())?;
    let process = s.process.as_ref().expect("started");
    let old_dir = process.output.path().to_owned();
    let pid = Pid::from_raw(i32::try_from(process.pid()).expect("pid")).expect("child");
    kill_process_group(pid, Signal::KILL).expect("kill child");
    s.submit(
        2,
        &[replace("body.tex", "Original.", "Original", "Changed")],
        &[],
        1,
    )?;
    let next = finish(&mut s)?;
    assert_ne!(initial.pages[0].hash, next.pages[0].hash);
    assert_eq!(initial.pages[1].hash, next.pages[1].hash);
    assert!(!old_dir.exists());
    Ok(())
}

#[test]
fn diagnostic_keeps_published_pages_and_resumes_after_correction() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let mut s = Live::new(root.path(), 72)?;
    let first = s.update(&[], &CancelToken::default())?;
    s.set_source(2, "body.tex", r"\undefinedControlSequence", 1, None)?;
    let bad = finish(&mut s)?;
    assert!(!bad.diagnostics.is_empty());
    assert_eq!(hashes(&first), hashes(&bad));
    assert!(!s.render_page(&bad.pages[0].hash, 1.0)?.is_empty());
    s.set_source(3, "body.tex", "Corrected.", 1, None)?;
    let good = finish(&mut s)?;
    assert!(good.diagnostics.is_empty());
    assert_ne!(hashes(&first), hashes(&good));
    Ok(())
}

#[test]
fn edited_and_restored_thesis_match_fresh_rgb_on_every_page() -> Result<(), TexError> {
    let _guard = exclusive();
    let path = "sections/study4.tex";
    let original = fs::read_to_string(zh().join(path))?;
    let mut s = Live::new(&zh(), 72)?;
    let first = s.update(&[], &CancelToken::default())?;
    for (rev, before, after) in [(2, "是否值得", "是否需要"), (3, "是否需要", "是否值得")]
    {
        let current = s.project.text(path)?;
        s.submit(rev, &[replace(path, &current, before, after)], &[], 10)?;
        let frame = finish_at_cursor(&mut s)?;
        let mut fresh = Live::new(&zh(), 72)?;
        let mut text = original.clone();
        if rev == 2 {
            let edit = replace(path, &original, before, after);
            text.replace_range(edit.range.from..edit.range.to, after);
        }
        fresh.set_source(1, path, &text, 10, None)?;
        let rebuilt = finish(&mut fresh)?;
        assert_eq!(hashes(&frame), hashes(&rebuilt));
        for (a, b) in s.pages.shown.values().zip(fresh.pages.shown.values()) {
            let rgb = |p: &LivePage| image::open(p.image()).expect("decode page").to_rgb8();
            assert_eq!(rgb(a).as_raw(), rgb(b).as_raw());
        }
        assert_eq!(first.pages[9].hash == frame.pages[9].hash, rev == 3);
    }
    Ok(())
}

#[test]
fn promoted_session_resumes_at_cursor_with_converged_citation() -> Result<(), TexError> {
    let _guard = exclusive();
    let path = "sections/study4.tex";
    let mut s = Live::new(&zh(), 72)?;
    s.update(&[], &CancelToken::default())?;
    let src = fs::read_to_string(zh().join(path))?;
    let marker = r"\texttt{H22cA}";
    let change = replace(path, &src, marker, &format!("{marker}\\cite{{leafKey}}"));
    s.submit(2, &[change], &[], 10)?;
    finish(&mut s)?;
    let mut candidate = s.candidate(
        2,
        &[(
            "main.aux".into(),
            b"\\relax\n\\bibcite{leafKey}{2}\n".to_vec(),
        )],
    )?;
    let converged = candidate.compile(&CancelToken::default())?;
    s.promote(candidate)?;
    let source = s.project.text(path)?;
    s.submit(
        3,
        &[replace(path, &source, "是否值得", "是否需要")],
        &[],
        10,
    )?;
    let frame = finish_at_cursor(&mut s)?;
    assert_ne!(converged.pages[9].hash, frame.pages[9].hash);
    let mut oracle = Live::new(&zh(), 72)?;
    let edit = replace(path, &source, "是否值得", "是否需要");
    let mut edited = source;
    edited.replace_range(edit.range.from..edit.range.to, "是否需要");
    let literal = edited.replace(
        r"\cite{leafKey}",
        r"{\expandafter\def\csname b@leafKey\endcsname{2}\cite{leafKey}}",
    );
    oracle.set_source(1, path, &literal, 10, None)?;
    assert_eq!(frame.pages[9].hash, finish(&mut oracle)?.pages[9].hash);
    Ok(())
}

#[cfg(unix)]
#[test]
fn stalled_child_is_rebuilt_and_late_candidate_cannot_promote() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let mut s = Live::new(root.path(), 72)?;
    s.update(&[], &CancelToken::default())?;
    let mut old = s.candidate(1, &[])?;
    old.compile(&CancelToken::default())?;
    s.set_source(2, "body.tex", "Second.", 1, None)?;
    assert!(matches!(s.promote(old), Err(TexError::Cancelled)));
    let p = s.process.as_mut().expect("child");
    let pid = p.pid();
    p.suspend();
    while !p.rx.try_iter().collect::<Vec<_>>().is_empty() {}
    s.last_progress = Instant::now()
        .checked_sub(Duration::from_secs(16))
        .expect("uptime");
    let mut fault = false;
    let frame = s.finish(&CancelToken::default(), &mut |e| {
        fault |= matches!(e, LiveEvent::Fault { .. });
    })?;
    assert!(fault);
    assert_eq!(frame.revision, 2);
    assert_ne!(s.process.as_ref().expect("replacement").pid(), pid);
    Ok(())
}

fn finish_at_cursor(s: &mut Live) -> Result<PreviewFrame, TexError> {
    let mut restored = None;
    let frame = s.finish(&CancelToken::default(), &mut |e| {
        if let LiveEvent::Frame { trace, .. } = e {
            restored = trace
                .iter()
                .find(|v| v[0] == "leaf-rollback")
                .and_then(|v| v[4].as_u64());
        }
    })?;
    assert_eq!(restored, Some(9));
    Ok(frame)
}

#[test]
fn included_graphic_refreshes_without_changing_the_original_project() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    fs::write(
        root.path().join("main.tex"),
        r"\documentclass{article}\usepackage{graphicx}\begin{document}\include{body}\end{document}",
    )?;
    fs::write(
        root.path().join("body.tex"),
        r"\includegraphics[width=20pt]{plot.png}",
    )?;
    let write_pixel = |color| {
        image::RgbImage::from_pixel(2, 2, image::Rgb(color))
            .save(root.path().join("plot.png"))
            .map_err(|e| TexError::Render(e.to_string()))
    };
    write_pixel([255, 0, 0])?;
    let mut live = Live::new(root.path(), 72)?;
    let before = live.update(&[], &CancelToken::default())?;
    write_pixel([0, 0, 255])?;
    live.submit(2, &[], &["plot.png".into()], 1)?;
    let after = finish(&mut live)?;
    assert!(after.diagnostics.is_empty());
    assert_ne!(hashes(&before), hashes(&after));
    let fresh = Live::new(root.path(), 72)?.update(&[], &CancelToken::default())?;
    assert_eq!(hashes(&fresh), hashes(&after));
    Ok(())
}

#[test]
fn published_pixels_live_until_the_last_reader_releases_them() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let mut engine = Live::new(root.path(), 72)?;
    engine.update(&[], &CancelToken::default())?;
    let lease = engine.pages.shown[&1].clone();
    let path = lease.image().to_owned();
    drop(engine);
    assert!(!lease.png(1.0)?.is_empty());
    drop(lease);
    assert!(!path.exists());
    Ok(())
}

#[path = "publication_tests.rs"]
mod publication;
