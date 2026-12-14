use leaf_blocks::{Catalog, Document};
use leaf_vcs::{
    Error, History, Overlay,
    Revision::{Commit, Current},
    Source,
};
#[cfg(unix)]
use std::os::unix::fs::symlink;
#[cfg(windows)]
use std::os::windows::fs::symlink_file as symlink;
use std::{error::Error as StdError, fs};
type Result = std::result::Result<(), Box<dyn StdError>>;

#[test]
fn excluded_source_does_not_leak_through_catalog() -> Result {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let h = History::init(root)?;
    fs::write(root.join(".gitignore"), "private.tex")?;
    fs::write(root.join("private.tex"), "private data")?;
    fs::write(root.join("main.tex"), "public")?;
    let doc = Document::open("private.tex", "private data".into(), &[])?;
    let mut catalog = Catalog::default();
    catalog
        .files
        .insert("private.tex".into(), doc.entries().to_vec());
    catalog.save(root)?;
    let v = h.capture(h.scan()?, Overlay::default())?;
    let id = h.snapshot(&v, Source::Idle)?.entry.id;
    assert!(h.read(Commit(id), "private.tex")?.is_none());
    let saved = h
        .read(Commit(id), ".leaf/blocks.json")?
        .ok_or("missing catalog")?;
    assert!(
        serde_json::from_slice::<Catalog>(&saved.bytes)?
            .files
            .is_empty()
    );
    assert!(matches!(
        h.milestone(&v, "safe"),
        Err(Error::Unavailable(_))
    ));
    assert!(Catalog::load(root)?.files.contains_key("private.tex"));
    Ok(())
}

#[test]
fn tracked_then_ignored_or_too_large() -> Result {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let h = History::init(root)?;
    let file = root.join("figure.png");
    fs::write(&file, [1, 2, 3])?;
    h.milestone(&h.capture(h.scan()?, Overlay::default())?, "first")?;
    fs::write(root.join(".gitignore"), "figure.png")?;
    fs::write(&file, [4, 5, 6])?;
    let v = h.capture(h.scan()?, Overlay::default())?;
    let second = h.milestone(&v, "second")?;
    let bytes = h
        .read(Commit(second.id), "figure.png")?
        .ok_or("missing tracked file")?
        .bytes;
    assert_eq!(bytes, [4, 5, 6]);
    fs::File::create(&file)?.set_len(50 * 1024 * 1024 + 1)?;
    let big = h.capture(h.scan()?, Overlay::default())?;
    assert!(h.diff(Commit(second.id), Current(&big), None)?.is_empty());
    let snapshot = h.snapshot(&big, Source::Idle)?;
    let third = h.milestone(&big, "third")?;
    assert!(h.read(Commit(snapshot.entry.id), "figure.png")?.is_none());
    assert_eq!(
        h.read(Commit(third.id), "figure.png")?
            .ok_or("removed tracked file")?
            .bytes,
        bytes
    );
    assert!(file.metadata()?.len() > 50 * 1024 * 1024);
    Ok(())
}

#[test]
fn replacing_an_input_with_a_link_cancels_capture() -> Result {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let h = History::init(root)?;
    let file = root.join("main.tex");
    fs::write(&file, "plain")?;
    let scan = h.scan()?;
    fs::remove_file(&file)?;
    symlink(root.join(".git/HEAD"), file)?;
    assert!(matches!(
        h.capture(scan, Overlay::default()),
        Err(Error::Conflict)
    ));
    assert!(h.list(None, None, 30)?.entries.is_empty());
    Ok(())
}

#[test]
fn attributes_that_change_blob_bytes_prevent_milestones() -> Result {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let h = History::init(root)?;
    fs::write(root.join("main.tex"), "$Id: stale $\r\n")?;
    for attr in ["text", "eol=lf", "ident", "working-tree-encoding=UTF-16"] {
        fs::write(root.join(".gitattributes"), format!("*.tex {attr}\n"))?;
        let v = h.capture(h.scan()?, Overlay::default())?;
        assert!(
            matches!(h.milestone(&v, "filtered"), Err(Error::Unavailable(_))),
            "{attr}"
        );
    }
    Ok(())
}

#[test]
fn invalidates_cached_blobs_when_mtime_and_length_are_preserved() -> Result {
    let dir = tempfile::tempdir()?;
    let root = dir.path();
    let h = History::init(root)?;
    let path = root.join("main.tex");
    fs::write(&path, "first")?;
    let modified = path.metadata()?.modified()?;
    let original = h.capture(h.scan()?, Overlay::default())?;
    assert_eq!(
        h.capture(h.scan()?, Overlay::default())?.tree,
        original.tree
    );
    fs::write(&path, "other")?;
    fs::File::open(&path)?.set_modified(modified)?;
    let changed = h.capture(h.scan()?, Overlay::default())?;
    assert_ne!(changed.tree, original.tree);
    assert_eq!(
        h.read(Current(&changed), "main.tex")?
            .ok_or("missing source")?
            .bytes,
        b"other"
    );
    Ok(())
}
