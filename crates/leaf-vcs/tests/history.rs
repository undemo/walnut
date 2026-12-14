#![allow(clippy::unwrap_used)]
use leaf_vcs::{
    Error, History, Kind, Overlay,
    Revision::{Commit, Current},
    Source, View, ignore_update,
};

#[cfg(windows)]
use std::os::windows::fs::symlink_dir as symlink;
use std::{fs, path::Path};
#[cfg(unix)]
use std::{os::unix::fs::symlink, process::Command};
use tempfile::{TempDir, tempdir};

fn project() -> (TempDir, History) {
    let root = tempdir().unwrap();
    fs::write(root.path().join("main.tex"), "first version").unwrap();
    let repo = History::init(root.path()).unwrap();
    (root, repo)
}
fn capture(h: &History) -> View {
    h.capture(h.scan().unwrap(), Overlay::default()).unwrap()
}
fn contents(h: &History, id: gix::ObjectId, p: &str) -> Vec<u8> {
    h.read(Commit(id), p).unwrap().unwrap().bytes
}

#[test]
fn unborn_and_milestone() {
    let (dir, h) = project();
    let root = dir.path();
    let head = fs::read(root.join(".git/HEAD")).unwrap();
    let old = capture(&h);
    let a = h.snapshot(&old, Source::Idle).unwrap();
    assert!(a.created && a.entry.parent.is_none());
    assert_eq!(fs::read(root.join(".git/HEAD")).unwrap(), head);
    assert!(!root.join(".git/index").exists());
    assert!(gix::open(root).unwrap().head().unwrap().is_unborn());
    let m = h.milestone(&old, " 初稿 ").unwrap();
    assert_eq!(h.list(None, None, 30).unwrap().entries.len(), 2);
    assert_eq!(
        m.kind,
        Kind::Milestone {
            name: "初稿".into(),
            external: false
        }
    );
    let git = gix::open(root).unwrap();
    let commit = git.head_commit().unwrap();
    assert_eq!(commit.message_raw().unwrap(), "初稿");
    assert_eq!(commit.parent_ids().count(), 0);
    let tree = commit.tree().unwrap();
    let main = tree.lookup_entry_by_path("main.tex").unwrap().unwrap();
    assert_eq!(
        git.open_index().unwrap().entries()[0].id,
        main.id().detach()
    );
    fs::write(root.join("main.tex"), "actual edit").unwrap();
    let m2 = h.milestone(&capture(&h), "第二稿").unwrap();
    assert_eq!(h.list(None, None, 30).unwrap().entries.len(), 3);
    assert_eq!(m2.parent, Some(m.id));
    assert_eq!(git.head_id().unwrap().detach(), m2.id);
    assert_eq!(h.list(None, None, 30).unwrap().entries[0].id, m2.id);
}

#[test]
fn preserve_staged_and_untracked() {
    let (dir, h) = project();
    let root = dir.path();
    let m = h.milestone(&capture(&h), "first").unwrap();
    let git = gix::open(root).unwrap();
    let head = git.head_name().unwrap();
    let index = root.join(".git/index");
    let main = root.join("main.tex");
    fs::write(&main, "staged").unwrap();
    let staged = capture(&h);
    git.index_from_tree(&staged.tree)
        .unwrap()
        .write_to(
            fs::File::create(&index).unwrap(),
            gix::index::write::Options::default(),
        )
        .unwrap();
    fs::write(&main, "unstaged").unwrap();
    let image = root.join("new.png");
    fs::write(&image, [0, 255, 1]).unwrap();
    let bytes = fs::read(&index).unwrap();
    let mut overlay = Overlay::default();
    overlay
        .unsaved
        .insert("main.tex".into(), b"newest".to_vec());
    let view = h.capture(h.scan().unwrap(), overlay).unwrap();
    let a = h.snapshot(&view, Source::Idle).unwrap().entry;
    assert_eq!(contents(&h, a.id, "main.tex"), b"newest");
    assert_eq!(contents(&h, a.id, "new.png"), [0, 255, 1]);
    assert!(matches!(h.milestone(&view, "no"), Err(Error::Busy(_))));
    assert_eq!(git.head_name().unwrap(), head);
    assert_eq!(git.head_id().unwrap().detach(), m.id);
    assert_eq!(fs::read(index).unwrap(), bytes);
    assert_eq!(fs::read(main).unwrap(), b"unstaged");
    assert_eq!(fs::read(image).unwrap(), [0, 255, 1]);
}

#[test]
fn ignores_metadata_and_size() {
    let (dir, h) = project();
    let root = dir.path();
    let rules = ignore_update("private*\r\n").unwrap();
    assert!(rules.starts_with("private*\r\n/.leaf/cache/\r\n"));
    assert_eq!(ignore_update(&rules), None);
    fs::write(root.join(".gitignore"), rules).unwrap();
    fs::create_dir_all(root.join(".leaf/cache")).unwrap();
    fs::create_dir(root.join(".leaf/sessions")).unwrap();
    fs::create_dir(root.join("figures")).unwrap();
    let excluded =
        "main.aux main.pdf .leaf/cache/a .leaf/sessions/test.jsonl private.tex figures/tmp.png";
    for p in excluded.split_whitespace() {
        fs::write(root.join(p), "ignored").unwrap();
    }
    fs::write(root.join("figures/.gitignore"), "tmp.png").unwrap();
    for p in [".leaf/glossary.toml", "figures/a.pdf"] {
        fs::write(root.join(p), "included").unwrap();
    }
    fs::File::create(root.join("large"))
        .unwrap()
        .set_len(50 * 1024 * 1024 + 1)
        .unwrap();
    let scan = h.scan().unwrap();
    assert!(scan.oversized.contains("large"));
    let view = h.capture(scan, Overlay::default()).unwrap();
    let a = h.snapshot(&view, Source::Idle).unwrap().entry.id;
    let tree = gix::open(root).unwrap();
    let committed = tree.find_commit(a).unwrap().tree().unwrap();
    for p in excluded.split_whitespace().chain(["large"]) {
        assert!(committed.lookup_entry_by_path(p).unwrap().is_none(), "{p}");
    }
    for p in [".leaf/glossary.toml", "figures/a.pdf"] {
        assert_eq!(contents(&h, a, p), b"included");
    }
    assert!(matches!(
        h.read(Current(&view), "large"),
        Err(Error::TooLarge(_))
    ));
    assert!(h.diff(Commit(a), Current(&view), None).unwrap().is_empty());
}

#[test]
fn detached_operation_or_lock() {
    let (dir, h) = project();
    let root = dir.path();
    let m = h.milestone(&capture(&h), "base").unwrap();
    for file in ["MERGE_HEAD", "index.lock"] {
        let marker = root.join(".git").join(file);
        fs::write(&marker, m.id.to_string()).unwrap();
        let v = capture(&h);
        assert!(matches!(h.milestone(&v, "blocked"), Err(Error::Busy(_))));
        h.snapshot(&v, Source::Idle).unwrap();
        fs::remove_file(marker).unwrap();
    }
    fs::create_dir(root.join(".git/rebase-merge")).unwrap();
    assert!(matches!(
        h.milestone(&capture(&h), "no"),
        Err(Error::Busy(_))
    ));
    fs::remove_dir(root.join(".git/rebase-merge")).unwrap();
    fs::write(root.join(".git/HEAD"), format!("{}\n", m.id)).unwrap();
    fs::write(root.join("main.tex"), "detached").unwrap();
    let v = capture(&h);
    assert!(h.snapshot(&v, Source::Idle).unwrap().created);
    assert!(matches!(h.milestone(&v, "no"), Err(Error::Busy(_))));
    assert!(gix::open(root).unwrap().head().unwrap().is_detached());
}

#[test]
fn project_boundary_and_special_files() {
    let (dir, parent) = project();
    let root = dir.path().join("sub");
    fs::create_dir(&root).unwrap();
    assert!(matches!(History::open(&root), Err(Error::Disabled)));
    let h = History::init(&root).unwrap();
    assert!(matches!(parent.scan(), Err(Error::Unavailable(_))));
    symlink(dir.path(), root.join("link")).unwrap();
    assert!(matches!(h.scan(), Err(Error::Unavailable(_))));
    #[cfg(windows)]
    fs::remove_dir(root.join("link")).unwrap();
    #[cfg(unix)]
    {
        fs::remove_file(root.join("link")).unwrap();
        assert!(
            Command::new("mkfifo")
                .arg(root.join("pipe"))
                .status()
                .unwrap()
                .success()
        );
        assert!(matches!(h.scan(), Err(Error::Unavailable(_))));
    }
    let extra = dir.path().join("other");
    fs::create_dir(&extra).unwrap();
    fs::write(extra.join(".git"), "gitdir: ../.git").unwrap();
    assert!(matches!(History::init(&extra), Err(Error::Unavailable(_))));
    let bare = tempdir().unwrap();
    gix::init_bare(bare.path()).unwrap();
    assert!(matches!(
        History::init(bare.path()),
        Err(Error::Unavailable(_))
    ));
}

#[test]
fn concurrent_writes_and_filters() {
    let (dir, h) = project();
    let root = dir.path();
    let scan = h.scan().unwrap();
    fs::write(root.join("file"), "changed").unwrap();
    assert!(matches!(
        h.capture(scan, Overlay::default()),
        Err(Error::Conflict)
    ));
    fs::write(root.join(".gitattributes"), "*.tex filter=cleaner\n").unwrap();
    let v = capture(&h);
    h.snapshot(&v, Source::Idle).unwrap();
    assert!(matches!(h.milestone(&v, "no"), Err(Error::Unavailable(_))));
}

fn external_branch(root: &Path, base: gix::ObjectId, tree: gix::ObjectId) -> gix::ObjectId {
    let mut git = gix::open(root).unwrap();
    git.committer_or_set_fallback("Other", "other@local")
        .unwrap();
    let who = git.committer().unwrap().unwrap();
    let id = git
        .commit_as(who, who, "refs/heads/other", "external", tree, [base])
        .unwrap()
        .detach();
    fs::write(root.join(".git/HEAD"), "ref: refs/heads/other\n").unwrap();
    id
}

fn check_pages(h: &History, added: gix::ObjectId, deleted: gix::ObjectId) -> String {
    let page = h.list(Some("second.tex"), None, 1).unwrap();
    assert_eq!(page.entries[0].id, deleted);
    assert_eq!(page.entries[0].parent, Some(added));
    assert_eq!(page.entries[0].files.modified, 1);
    let next = page.next.as_deref().unwrap();
    let end = h.list(Some("second.tex"), Some(next), 1).unwrap();
    assert_eq!(end.entries[0].id, added);
    assert!(end.next.is_none());
    let diff = h
        .diff(Commit(added), Commit(deleted), Some("second.tex"))
        .unwrap();
    assert_eq!(diff[0].blocks[0].before.as_ref().unwrap().text, "other");
    next.to_owned()
}

#[test]
fn page_filter_and_branch_switch() {
    let (dir, h) = project();
    let m = h.milestone(&capture(&h), "base").unwrap();
    let path = dir.path().join("second.tex");
    fs::write(&path, "other").unwrap();
    let added = h.snapshot(&capture(&h), Source::Idle).unwrap().entry;
    fs::write(dir.path().join("main.tex"), "other edit").unwrap();
    h.snapshot(&capture(&h), Source::RestoreBefore).unwrap();
    fs::remove_file(path).unwrap();
    let view = capture(&h);
    let deleted = h.snapshot(&view, Source::Idle).unwrap().entry;
    let cursor = check_pages(&h, added.id, deleted.id);
    let other = external_branch(dir.path(), m.id, view.tree);
    assert!(matches!(
        h.list(Some("second.tex"), Some(&cursor), 1),
        Err(Error::Conflict)
    ));
    assert!(matches!(
        h.snapshot(&view, Source::Idle),
        Err(Error::Conflict)
    ));
    let entries = h.list(None, None, 30).unwrap().entries;
    let kind = Kind::Milestone {
        name: "external".into(),
        external: true,
    };
    assert!(
        entries
            .iter()
            .any(|entry| entry.id == other && entry.kind == kind)
    );
    assert!(entries.iter().any(|entry| entry.id == deleted.id));
    assert!(h.read(Commit(view.tree), "main.tex").is_err());
}
