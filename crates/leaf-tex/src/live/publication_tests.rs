use super::*;
use xxhash_rust::xxh3::Xxh3;

#[test]
fn unexplained_empty_incremental_output_recovers_the_latest_source() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let mut live = Live::new(root.path(), 72)?;
    live.update(&[], &CancelToken::default())?;
    let change = replace("body.tex", "Original.", "Original", "Updated");
    live.submit(2, &[change], &[], 1)?;
    let expected = finish(&mut live)?;
    let fault = live.end_frame(0).expect_err("empty incremental output");
    live.recover(fault)?;
    let rebuilt = finish(&mut live)?;
    assert!(rebuilt.diagnostics.is_empty());
    assert_eq!(hashes(&rebuilt), hashes(&expected));
    Ok(())
}

#[test]
fn late_error_preserves_new_prefix_and_previous_suffix() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let source = |first: &str, tail: &str| {
        format!(
            r"\documentclass{{article}}\begin{{document}}{first}\newpage Middle.\newpage {tail}\end{{document}}"
        )
    };
    let mut s = Live::new(root.path(), 72)?;
    s.set_source(1, "main.tex", &source("Old.", "Tail."), 1, None)?;
    let old = finish(&mut s)?;
    s.set_source(
        2,
        "main.tex",
        &source("New.", r"\undefinedControlSequence"),
        1,
        None,
    )?;
    let mut prefix = None;
    let failed = s.finish(&CancelToken::default(), &mut |e| {
        if let LiveEvent::Page { page, .. } = e
            && page.page.index == 1
        {
            prefix = Some(page.page.hash.clone());
        }
    })?;
    assert!(failed.diagnostics.iter().any(|d| d.severity == "error"));
    assert_eq!(failed.pages.len(), 3);
    assert_ne!(failed.pages[0].hash, old.pages[0].hash);
    assert_eq!(prefix.as_ref(), Some(&failed.pages[0].hash));
    assert_eq!(failed.pages[2].hash, old.pages[2].hash);
    Ok(())
}

#[test]
fn native_density_keys_match_captured_pixels() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let mut s = Live::new(root.path(), 72)?;
    let canonical = s.update(&[], &CancelToken::default())?;
    assert!(matches!(
        s.render_page(&canonical.pages[0].hash, 2.0),
        Err(TexError::InvalidScale)
    ));
    s.change_density(2, 144, 1)?;
    let dense = finish(&mut s)?;
    assert_ne!(hashes(&canonical), hashes(&dense));
    for p in s.pages.shown.values() {
        let rgb = image::open(p.image()).expect("capture").into_rgb8();
        let mut hash = Xxh3::new();
        hash.update(&rgb.width().to_be_bytes());
        hash.update(&rgb.height().to_be_bytes());
        hash.update(rgb.as_raw());
        let native = image::load_from_memory(&p.png(2.0)?)
            .expect("PNG")
            .into_rgb8();
        assert_eq!(native.as_raw(), rgb.as_raw());
        assert_eq!(format!("{:032x}", hash.digest128()), p.page.hash);
    }
    Ok(())
}

#[test]
fn failed_batch_leaves_revision_and_sources_available_for_retry() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let mut s = Live::new(root.path(), 72)?;
    let original = s.update(&[], &CancelToken::default())?;
    let initial_pid = s.process.as_ref().expect("child").pid();
    let edit = || replace("body.tex", "Original.", "Original", "Edited");
    let missing = replace("missing.tex", "text", "text", "changed");
    assert!(s.submit(2, &[edit(), missing], &[], 1).is_err());
    assert_eq!(s.desired, 1);
    assert_eq!(
        fs::read_to_string(s.project.dir.path().join("body.tex"))?,
        "Original."
    );
    let master = fs::read_to_string(root.path().join("main.tex"))?;
    let tail = replace("main.tex", &master, "Tail.", "New tail.");
    s.submit(2, &[edit(), tail], &[], 1)?;
    let pid = s.process.as_ref().expect("child").pid();
    let result = s.finish(&CancelToken::default(), &mut |event| {
        if let LiveEvent::Page { revision, .. } = event {
            assert_eq!(*revision, 2);
        }
    })?;
    assert_eq!(pid, initial_pid);
    assert!(result.diagnostics.is_empty());
    assert_ne!(result.pages[0].hash, original.pages[0].hash);
    assert_ne!(result.pages[1].hash, original.pages[1].hash);
    Ok(())
}

#[cfg(unix)]
#[test]
fn stopping_after_promotion_reaps_the_retired_group() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let mut live = Live::new(root.path(), 72)?;
    live.update(&[], &CancelToken::default())?;
    let pid = live.process.as_ref().expect("live").pid();
    let old_group = Pid::from_raw(i32::try_from(pid).expect("pid")).expect("group");
    let mut next = live.candidate(1, &[])?;
    next.compile(&CancelToken::default())?;
    live.promote(next)?;
    live.stop()?;
    assert_eq!(
        rustix::process::test_kill_process_group(old_group),
        Err(rustix::io::Errno::SRCH)
    );
    Ok(())
}

#[test]
fn external_text_creation_is_visible_in_the_same_session() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    fs::write(
        root.path().join("main.tex"),
        r"\documentclass{article}\begin{document}\IfFileExists{extra.tex}{\input{extra}}{Original.}\end{document}",
    )?;
    let mut live = Live::new(root.path(), 72)?;
    let original = live.update(&[], &CancelToken::default())?;
    let pid = live.process.as_ref().expect("live").pid();
    fs::write(root.path().join("extra.tex"), "Added.")?;
    live.submit(2, &[], &["extra.tex".into()], 1)?;
    let result = finish(&mut live)?;
    let fresh = Live::new(root.path(), 72)?.update(&[], &CancelToken::default())?;
    assert_eq!(pid, live.process.as_ref().expect("live").pid());
    assert_ne!(hashes(&original), hashes(&result));
    assert_eq!(hashes(&fresh), hashes(&result));
    Ok(())
}

#[test]
fn ordered_edits_share_new_text_without_publishing_intermediate_errors() -> Result<(), TexError> {
    let _guard = exclusive();
    let root = small()?;
    let mut live = Live::new(root.path(), 72)?;
    live.update(&[], &CancelToken::default())?;
    let invalid = r"\undefinedControlSequence";
    let first = replace("body.tex", "Original.", "Original.", invalid);
    let second = replace("body.tex", invalid, invalid, "Corrected.");
    live.submit(2, &[first, second], &[], 1)?;
    let result = live.finish(&CancelToken::default(), &mut |event| {
        if let LiveEvent::Frame { frame, .. } = event {
            assert_eq!(frame.revision, 2);
            assert!(frame.diagnostics.is_empty());
        }
    })?;
    fs::write(root.path().join("body.tex"), "Corrected.")?;
    let fresh = Live::new(root.path(), 72)?.update(&[], &CancelToken::default())?;
    assert_eq!(hashes(&result), hashes(&fresh));
    Ok(())
}

#[test]
fn edits_to_an_unopened_chapter_during_startup_reach_the_same_worker() -> Result<(), TexError> {
    let _guard = exclusive();
    let path = "sections/study4.tex";
    let source = fs::read_to_string(zh().join(path))?;
    let mut live = Live::new(&zh(), 72)?;
    live.submit(1, &[], &[], 10)?;
    let pid = live.process.as_ref().expect("child").pid();
    let mut latest = source.clone();
    for revision in 2..=12 {
        let change = replace(path, &latest, "调整仪器", "仍调整仪器");
        latest.replace_range(change.range.from..change.range.to, &change.insert);
        live.submit(revision, &[change], &[], 10)?;
        std::thread::sleep(Duration::from_millis(12));
    }
    let output = live.finish(&CancelToken::default(), &mut |event| {
        assert!(!matches!(event, LiveEvent::Fault { .. }));
    })?;
    assert_eq!(pid, live.process.as_ref().expect("same child").pid());
    let mut oracle = Live::new(&zh(), 72)?;
    oracle.set_source(1, path, &latest, 10, None)?;
    assert_eq!(hashes(&output), hashes(&finish(&mut oracle)?));
    Ok(())
}
