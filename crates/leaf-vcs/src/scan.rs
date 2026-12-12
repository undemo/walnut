use crate::{Error, History, LIMIT, Result, tree::Files};
use gix::{AttributeStack, ObjectId, worktree::stack::state::attributes::Source};
use std::{
    collections::{BTreeMap, BTreeSet},
    fs,
    os::unix::fs::MetadataExt,
    path::Path,
};

const RULES: &[&str] = &[
    "/.leaf/cache/",
    "/main.pdf",
    "*.aux",
    "*.log",
    "*.toc",
    "*.out",
    "*.synctex.gz",
    "*.xdv",
    "*.bbl",
    "*.blg",
    "*.bcf",
    "*.run.xml",
    "*.fls",
    "*.fdb_latexmk",
];

/// Produce the content for Workspace.apply only if rules are missing.
#[must_use]
pub fn ignore_update(old: &str) -> Option<String> {
    let mut new = old.to_owned();
    let newline = if old.contains("\r\n") { "\r\n" } else { "\n" };
    for rule in RULES {
        if old.lines().any(|line| line == *rule) {
            continue;
        }
        if !new.is_empty() && !new.ends_with('\n') {
            new.push_str(newline);
        }
        new.push_str(rule);
        new.push_str(newline);
    }
    (new != old).then_some(new)
}

pub(crate) fn managed(path: &str) -> bool {
    let visible = path.split('/').enumerate().all(|(i, p)| {
        !p.is_empty()
            && p != "node_modules"
            && !p.contains(['\\', ':'])
            && (!p.starts_with('.') || i == 0 && p == ".leaf")
    });
    path == ".gitignore"
        || visible
            && !path.starts_with(".leaf/cache/")
            && path != ".leaf/sessions"
            && !path.starts_with(".leaf/sessions/")
            && path != "main.pdf"
            && (path.starts_with(".leaf/")
                || !RULES
                    .iter()
                    .filter_map(|r| r.strip_prefix('*'))
                    .any(|s| path.ends_with(s)))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct Stamp {
    inode: u64,
    size: u64,
    mtime_ns: i128,
    ctime_ns: i128,
    pub executable: bool,
}
impl Stamp {
    pub(crate) fn fingerprint(&self) -> String {
        format!(
            "{}/{}/{}/{}",
            self.inode, self.mtime_ns, self.size, self.ctime_ns
        )
    }
}
impl From<&fs::Metadata> for Stamp {
    fn from(m: &fs::Metadata) -> Self {
        let nanos = |s: i64, ns: i64| i128::from(s) * 1_000_000_000 + i128::from(ns);
        Self {
            inode: m.ino(),
            size: m.len(),
            mtime_ns: nanos(m.mtime(), m.mtime_nsec()),
            ctime_ns: nanos(m.ctime(), m.ctime_nsec()),
            executable: m.mode() & 0o111 != 0,
        }
    }
}

/// Metadata captured before Workspace hands off its in-memory overlay.
#[derive(Clone, PartialEq, Eq)]
pub struct Scan {
    pub(crate) head: Option<ObjectId>,
    pub(crate) branch: Option<gix::refs::FullName>,
    pub(crate) files: BTreeMap<String, Stamp>,
    pub(crate) filtered: bool,
    pub oversized: BTreeSet<String>,
    pub(crate) ignored: BTreeSet<String>,
}

impl History {
    /// # Errors
    /// Reports unsafe filesystem entries or inaccessible project metadata.
    pub fn scan(&self) -> Result<Scan> {
        self.scan_including(&[])
    }
    /// Validate paths required by an upcoming workspace write against the same ignore rules.
    /// # Errors
    /// Rejects unmanaged, ignored or oversized destinations.
    pub fn scan_including(&self, required: &[String]) -> Result<Scan> {
        let head = self.head()?;
        let tracked = self.commit_files(head)?;
        let mut scan = Scan {
            head,
            branch: self.repo.head_name()?,
            files: BTreeMap::new(),
            filtered: false,
            oversized: BTreeSet::new(),
            ignored: BTreeSet::new(),
        };
        let mut rules = self.repo.attributes(
            &gix::index::State::new(self.repo.object_hash()),
            Source::WorktreeThenIdMapping,
            gix::worktree::stack::state::ignore::Source::default(),
            None,
        )?;
        scan.visit(self.root(), "", &tracked, &mut rules)?;
        for path in required {
            if !managed(path)
                || scan.oversized.contains(path)
                || (!tracked.contains_key(path) && rules.at_path(path, None)?.is_excluded())
            {
                return Err(Error::Unavailable(path.clone()));
            }
        }
        Ok(scan)
    }
    pub(crate) fn root(&self) -> &Path {
        self.repo
            .git_dir()
            .parent()
            .unwrap_or_else(|| self.repo.git_dir())
    }
}

impl Scan {
    fn visit(
        &mut self,
        root: &Path,
        dir: &str,
        tracked: &Files,
        rules: &mut AttributeStack<'_>,
    ) -> Result<()> {
        for entry in fs::read_dir(root.join(dir))? {
            let entry = entry?;
            let name = entry
                .file_name()
                .into_string()
                .map_err(|_| Error::Invalid)?;
            let path = format!("{dir}{name}");
            if name == ".git" && !dir.is_empty() {
                return Err(Error::Unavailable(path));
            }
            if !managed(&path) || path == ".leaf/cache" {
                continue;
            }
            let kind = entry.file_type()?;
            if kind.is_dir() {
                self.visit(root, &format!("{path}/"), tracked, rules)?;
            } else {
                if !kind.is_file() {
                    return Err(Error::Unavailable(path));
                }
                self.record(path, &entry.metadata()?, tracked, rules)?;
            }
        }
        Ok(())
    }

    fn record(
        &mut self,
        path: String,
        m: &fs::Metadata,
        tracked: &Files,
        rules: &mut AttributeStack<'_>,
    ) -> Result<()> {
        let mut attrs = rules.selected_attribute_matches([
            "filter",
            "working-tree-encoding",
            "eol",
            "text",
            "ident",
        ]);
        let state = rules.at_path(&path, None)?;
        if !tracked.contains_key(&path) && state.is_excluded() {
            if path.starts_with(".leaf/") {
                return Err(Error::Unavailable(path));
            }
            self.ignored.insert(path);
        } else if m.len() > LIMIT {
            self.oversized.insert(path);
        } else {
            if state.matching_attributes(&mut attrs) {
                self.filtered |= attrs.iter_selected().any(|m| {
                    let s = m.assignment.state;
                    !s.is_unspecified() && !s.is_unset()
                });
            }
            self.files.insert(path, Stamp::from(m));
        }
        Ok(())
    }
}
