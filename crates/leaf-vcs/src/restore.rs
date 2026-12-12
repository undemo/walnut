//! Prepare immutable writes and a post-restore tree without modifying the worktree.
use crate::{
    CATALOG, Error, File, History, LIMIT, Result, Revision, Summary, View,
    scan::managed,
    timeline::changed,
    tree::{Files, mode},
};
use gix::ObjectId;
use leaf_blocks::{Catalog, history::restore};

pub enum Scope {
    Project,
    File(String),
    Block { path: String, id: String },
}

pub struct Write {
    pub path: String,
    pub expected: Option<String>,
    pub file: Option<File>,
    pub entries: Option<String>,
}

pub struct Plan {
    pub writes: Vec<Write>,
    pub files: Summary,
    pub tree: ObjectId,
}

pub(crate) fn allowed(view: &View, p: &str, present: bool) -> bool {
    managed(p)
        && p != CATALOG
        && (p != "main.tex" || present)
        && !view.scan.ignored.contains(p)
        && !view.scan.oversized.contains(p)
}

impl History {
    /// # Errors
    /// Rejects stale views, unsafe scopes and lost identities before any publication.
    pub fn plan(
        &self,
        view: &View,
        expected: ObjectId,
        entry: ObjectId,
        scope: Scope,
    ) -> Result<Plan> {
        if view.tree != expected {
            return Err(Error::Conflict);
        }
        let target = self.files(Revision::Commit(entry))?;
        let current = self.tree_files(view.tree)?;
        let writes = match scope {
            Scope::Block { path, id } => vec![self.block_write(view, entry, &path, &id)?],
            Scope::File(path) => {
                if view.scan.oversized.contains(&path) {
                    return Err(Error::TooLarge(path));
                }
                if !allowed(view, &path, target.contains_key(&path))
                    || !target.contains_key(&path) && !current.contains_key(&path)
                {
                    return Err(Error::FileUnavailable);
                }
                if target.get(&path) == current.get(&path) {
                    return Err(Error::Unchanged);
                }
                vec![self.write_file(view, &target, &self.identities(&target)?, &path)?]
            }
            Scope::Project => self.project(view, &current, &target)?,
        };
        self.projected(view, &current, writes)
    }

    fn project(&self, view: &View, current: &Files, target: &Files) -> Result<Vec<Write>> {
        if !target.contains_key("main.tex") {
            return Err(Error::FileUnavailable);
        }
        let catalog = self.identities(target)?;
        let mut writes = Vec::new();
        for path in changed(current, target) {
            if path == CATALOG || view.scan.oversized.contains(path) {
                continue;
            }
            match self.write_file(view, target, &catalog, path) {
                Err(Error::TooLarge(_)) => {}
                file => writes.push(file?),
            }
        }
        Ok(writes)
    }

    fn write_file(
        &self,
        view: &View,
        target: &Files,
        catalog: &Catalog,
        path: &str,
    ) -> Result<Write> {
        if !allowed(view, path, target.contains_key(path)) {
            return Err(Error::FileUnavailable);
        }
        let file = target
            .get(path)
            .map(|blob| self.file(path, *blob))
            .transpose()?;
        let entries = (file.is_some() && path.to_ascii_lowercase().ends_with(".tex"))
            .then(|| serde_json::to_string(catalog.files.get(path).map_or(&[][..], Vec::as_slice)))
            .transpose()?;
        Ok(Write {
            path: path.into(),
            file,
            entries,
            expected: view
                .scan
                .files
                .get(path)
                .map(super::scan::Stamp::fingerprint),
        })
    }

    fn block_write(&self, view: &View, entry: ObjectId, path: &str, id: &str) -> Result<Write> {
        let diff = self.diff(Revision::Commit(entry), Revision::Current(view), Some(path))?;
        let change = diff
            .first()
            .filter(|d| d.restorable)
            .ok_or(Error::AnchorLost)?;
        let mut text = restore(&change.sources[1], &change.blocks, id).ok_or(Error::AnchorLost)?;
        let mut file = self
            .read(Revision::Current(view), path)?
            .ok_or(Error::AnchorLost)?;
        if file.bytes.windows(2).any(|w| w == b"\r\n") {
            text = text.replace('\n', "\r\n");
        }
        file.bytes = text.into_bytes();
        Ok(Write {
            path: path.into(),
            file: Some(file),
            entries: None,
            expected: view
                .scan
                .files
                .get(path)
                .map(super::scan::Stamp::fingerprint),
        })
    }

    fn projected(&self, view: &View, current: &Files, writes: Vec<Write>) -> Result<Plan> {
        if writes.is_empty() {
            return Err(Error::Unchanged);
        }
        let mut tree = self.repo.edit_tree(view.tree)?;
        let mut files = Summary::default();
        for write in &writes {
            if let Some(file) = &write.file {
                tree.upsert(
                    &write.path,
                    mode(file.executable),
                    self.repo.write_blob(&file.bytes)?,
                )?;
                if current.contains_key(&write.path) {
                    files.modified += 1;
                } else {
                    files.added += 1;
                }
            } else {
                tree.remove(&write.path)?;
                files.deleted += 1;
            }
        }
        Ok(Plan {
            writes,
            files,
            tree: tree.write()?.detach(),
        })
    }

    /// Attach the exact block identities captured at batch publication.
    /// # Errors
    /// Propagates catalog and git storage failures.
    pub fn after_tree(
        &self,
        view: &View,
        tree: ObjectId,
        mut catalog: Catalog,
    ) -> Result<ObjectId> {
        let files = self.tree_files(tree)?;
        catalog.files.retain(|path, _| files.contains_key(path));
        let mut editor = self.repo.edit_tree(tree)?;
        let bytes = serde_json::to_vec(&catalog)?;
        if bytes.len() as u64 <= LIMIT && !view.scan.oversized.contains(CATALOG) {
            editor.upsert(CATALOG, mode(false), self.repo.write_blob(bytes)?)?;
        } else {
            editor.remove(CATALOG)?;
        }
        Ok(editor.write()?.detach())
    }
}
