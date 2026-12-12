use leaf_vcs::{
    History, Overlay,
    Revision::{Commit, Current},
    Scope, Source, Summary,
};
use std::{error::Error, fs};

#[test]
fn old_recovery_points_stay_readable_but_do_not_consume_pages() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("main.tex");
    let history = History::init(dir.path())?;
    let capture = || history.capture(history.scan()?, Overlay::default());
    fs::write(&path, "first")?;
    let first = history.snapshot(&capture()?, Source::Idle)?.entry.id;
    let mut repo = gix::open(dir.path())?;
    repo.committer_or_set_fallback("Leaf", "leaf@local")?;
    let mut parent = first;
    for source in ["restore-before", "restore-after", "milestone-before"] {
        fs::write(&path, source)?;
        let tree = capture()?.tree;
        let who = repo.committer().ok_or("missing identity")??;
        let msg = format!(r#"{{"source":"{source}","time":42,"head":null}}"#);
        parent = repo
            .commit_as(who, who, "refs/leaf/snapshots", msg, tree, [parent])?
            .detach();
        let file = history.read(Commit(parent), "main.tex")?.ok_or("missing")?;
        assert_eq!(file.bytes, source.as_bytes());
    }
    let visible = history.list(None, None, 1)?;
    assert_eq!(visible.entries[0].id, first);
    assert!(visible.next.is_none());
    let latest = history.snapshot(&capture()?, Source::Idle)?;
    assert!(latest.created);
    let page = history.list(Some("main.tex"), None, 1)?;
    assert_eq!(page.entries[0].parent, Some(first));
    assert_eq!(page.entries[0].files.modified, 1);
    fs::write(&path, "one more hidden point")?;
    history.snapshot(&capture()?, Source::RestoreBefore)?;
    let tail = history.list(Some("main.tex"), page.next.as_deref(), 1)?;
    assert_eq!(tail.entries[0].id, first);
    assert!(tail.next.is_none());
    Ok(())
}

#[test]
fn hidden_metadata_is_still_part_of_project_recovery() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let history = History::init(root)?;
    let capture = || history.capture(history.scan()?, Overlay::default());
    let meta = ".leaf/nested/settings.json";
    fs::create_dir_all(root.join(".leaf/nested"))?;
    fs::write(root.join("main.tex"), "first")?;
    fs::write(root.join(meta), "old")?;
    let first = history.milestone(&capture()?, "initial")?;
    assert_eq!(first.files.added, 1);
    fs::write(root.join(meta), "new")?;
    leaf_blocks::Catalog::default().save(root)?;
    let view = capture()?;
    let second = history.milestone(&view, "metadata")?;
    assert_eq!(second.files, Summary::default());
    assert!(
        history
            .diff(Commit(first.id), Current(&view), None)?
            .is_empty()
    );
    assert!(
        history
            .diff(Commit(first.id), Commit(second.id), Some(meta))?
            .is_empty()
    );
    assert!(history.list(Some(meta), None, 10)?.entries.is_empty());
    let plan = history.plan(&view, view.tree, first.id, Scope::Project)?;
    let write = plan
        .writes
        .iter()
        .find(|w| w.path == meta)
        .ok_or("missing metadata")?;
    assert_eq!(write.file.as_ref().ok_or("missing content")?.bytes, b"old");
    Ok(())
}

#[test]
fn mixed_changes_only_count_visible_files() -> Result<(), Box<dyn Error>> {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let history = History::init(root)?;
    let save = || {
        history.snapshot(
            &history.capture(history.scan()?, Overlay::default())?,
            Source::Idle,
        )
    };
    fs::create_dir_all(root.join(".leaf"))?;
    fs::write(root.join(".leaf/old"), "internal")?;
    fs::write(root.join("main.tex"), "before")?;
    let first = save()?.entry;
    fs::remove_file(root.join(".leaf/old"))?;
    fs::write(root.join(".leaf/new"), "internal")?;
    fs::write(root.join("main.tex"), "after")?;
    let second = save()?.entry;
    let diff = history.diff(Commit(first.id), Commit(second.id), None)?;
    assert_eq!(diff.len(), 1);
    assert_eq!(diff[0].path, "main.tex");
    let list = history.list(Some("main.tex"), None, 1)?;
    assert_eq!(
        list.entries[0].files,
        Summary {
            modified: 1,
            ..Summary::default()
        }
    );
    Ok(())
}
