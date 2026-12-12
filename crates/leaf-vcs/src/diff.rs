use crate::{
    CATALOG, Error, History, LIMIT, Result, View, scan::managed, timeline::visible_changes,
    tree::Files,
};
use gix::{ObjectId, objs::tree::EntryKind};
use leaf_blocks::{
    Catalog,
    history::{Change, Difference, Version, compare},
};

#[derive(Clone, Copy)]
pub enum Revision<'a> {
    Commit(ObjectId),
    Current(&'a View),
}

impl Revision<'_> {
    fn oversized(self, path: &str) -> bool {
        matches!(self, Self::Current(view) if view.scan.oversized.contains(path))
    }
}

pub struct File {
    pub bytes: Vec<u8>,
    pub executable: bool,
}

pub struct FileDiff {
    pub path: String,
    pub restorable: bool,
    pub change: Change,
    pub binary: bool,
    pub blocks: Vec<Difference>,
    /// Logical source for converting ranges at the binding boundary.
    pub sources: [String; 2],
}

type Blob = (ObjectId, EntryKind);
impl History {
    pub(crate) fn files(&self, revision: Revision<'_>) -> Result<Files> {
        self.tree_files(match revision {
            Revision::Commit(id) => self.version_tree(id)?,
            Revision::Current(view) => view.tree,
        })
    }
    pub(crate) fn file(&self, path: &str, (oid, mode): Blob) -> Result<File> {
        if !matches!(mode, EntryKind::Blob | EntryKind::BlobExecutable) {
            return Err(Error::Unavailable(path.into()));
        }
        if self.repo.find_header(oid)?.size() > LIMIT {
            return Err(Error::TooLarge(path.into()));
        }
        Ok(File {
            bytes: self.repo.find_blob(oid)?.take_data(),
            executable: mode == EntryKind::BlobExecutable,
        })
    }
    /// Read a managed file from the selected history, distinguishing absence from empty data.
    /// # Errors
    /// Rejects indirect paths, large blobs and unreachable commits.
    pub fn read(&self, revision: Revision<'_>, path: &str) -> Result<Option<File>> {
        if !managed(path) {
            return Err(Error::Invalid);
        }
        if revision.oversized(path) {
            return Err(Error::TooLarge(path.into()));
        }
        self.files(revision)?
            .get(path)
            .map(|v| self.file(path, *v))
            .transpose()
    }

    pub(crate) fn identities(&self, files: &Files) -> Result<Catalog> {
        let Some(&entry) = files.get(CATALOG) else {
            return Ok(Catalog::default());
        };
        if self.repo.find_header(entry.0)?.size() > LIMIT {
            return Ok(Catalog::default());
        }
        let bytes = self.file(CATALOG, entry)?.bytes;
        Ok(serde_json::from_slice(&bytes)?)
    }

    /// Compare two historical or captured trees. Non-TeX files are summarized by path only.
    /// # Errors
    /// Reports unavailable versions, unsafe entries and invalid block catalogs.
    pub fn diff(
        &self,
        from: Revision<'_>,
        to: Revision<'_>,
        path: Option<&str>,
    ) -> Result<Vec<FileDiff>> {
        let a = self.files(from)?;
        let b = self.files(to)?;
        let mut changes = Vec::new();
        let mut catalogs = None;
        'paths: for p in visible_changes(&a, &b) {
            if path.is_some_and(|f| p != f) || from.oversized(p) || to.oversized(p) {
                continue;
            }
            let mut result = FileDiff::new(p, a.contains_key(p), b.contains_key(p));
            for (i, files) in [&a, &b].iter().enumerate() {
                if let Some(&entry) = files.get(p) {
                    let file = match self.file(p, entry) {
                        Err(Error::TooLarge(_)) => continue 'paths,
                        other => other?,
                    };
                    result.inspect(i, &file);
                }
            }
            if result.is_tex() {
                if catalogs.is_none() {
                    catalogs = Some([self.identities(&a)?, self.identities(&b)?]);
                }
                if let Some(c) = &catalogs {
                    result.compare(c)?;
                }
            }
            if let (Revision::Commit(_), Revision::Current(view)) = (from, to) {
                result.restorable = crate::restore::allowed(view, p, a.contains_key(p));
            }
            changes.push(result);
        }
        Ok(changes)
    }
}

impl FileDiff {
    fn new(path: &str, old: bool, new: bool) -> Self {
        let change = if !old {
            Change::Added
        } else if !new {
            Change::Deleted
        } else {
            Change::Modified
        };
        Self {
            path: path.to_owned(),
            restorable: false,
            change,
            binary: false,
            blocks: vec![],
            sources: Default::default(),
        }
    }
    fn is_tex(&self) -> bool {
        !self.binary && self.path.to_ascii_lowercase().ends_with(".tex")
    }
    fn inspect(&mut self, i: usize, file: &File) {
        if let Ok(s) = std::str::from_utf8(&file.bytes)
            && !s.contains('\0')
        {
            if self.is_tex() {
                self.sources[i] = s.replace("\r\n", "\n").replace('\r', "\n");
            }
        } else {
            self.binary = true;
        }
    }
    fn compare(&mut self, catalogs: &[Catalog; 2]) -> Result<()> {
        let version = |i: usize| Version {
            source: &self.sources[i],
            entries: catalogs[i].files.get(&self.path).map(Vec::as_slice),
        };
        self.blocks = compare(&self.path, version(0), version(1))?;
        Ok(())
    }
}
