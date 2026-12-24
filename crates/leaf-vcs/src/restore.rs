//! Prepare immutable writes and a post-restore tree without modifying the worktree.
use crate::{
    CATALOG, Error, File, History, LIMIT, Result, Revision, Summary, View,
    scan::managed,
    timeline::changed,
    tree::{Files, mode},
};
use gix::ObjectId;
use leaf_blocks::{Catalog, history::restore};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

const ALIGN: &str = ".leaf/align.json";

#[derive(Default, Deserialize, Serialize, PartialEq)]
struct Alignment {
    files: Map<String, Value>,
    #[serde(default)]
    groups: Map<String, Value>,
    #[serde(flatten)]
    settings: Map<String, Value>,
}

impl Alignment {
    // Settings belong to the whole manuscript. Never switch the language of other files.
    fn restore(&mut self, target: &Self, path: &str) -> Result<()> {
        self.files.remove(path);
        self.groups.remove(path);
        if let Some(rows) = target.files.get(path) {
            if self.files.is_empty() {
                self.settings.clone_from(&target.settings);
            } else if self.settings != target.settings {
                return Err(Error::Unavailable("双语方向不一致，请回滚整个项目".into()));
            }
            self.files.insert(path.into(), rows.clone());
            if let Some(groups) = target.groups.get(path) {
                self.groups.insert(path.into(), groups.clone());
            }
        }
        Ok(())
    }
}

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
                self.restore_file(view, &current, &target, &path)?
            }
            Scope::Project => self.project(view, &current, &target)?,
        };
        self.projected(view, &current, writes)
    }

    fn alignment(&self, files: &Files) -> Result<Alignment> {
        let Some(&entry) = files.get(ALIGN) else {
            return Ok(Alignment::default());
        };
        Ok(serde_json::from_slice(&self.file(ALIGN, entry)?.bytes)?)
    }

    fn restore_file(
        &self,
        view: &View,
        current: &Files,
        target: &Files,
        path: &str,
    ) -> Result<Vec<Write>> {
        let catalog = self.identities(target)?;
        let mut writes = Vec::new();
        if current.get(path) != target.get(path) {
            writes.push(self.write_file(view, target, &catalog, path)?);
        }
        if path.starts_with(".leaf/") || !path.to_ascii_lowercase().ends_with(".tex") {
            return Ok(writes);
        }
        let shadow = format!(".leaf/zh/{path}");
        let mut table = self.alignment(current)?;
        let old = self.alignment(target)?;
        if !table.files.contains_key(path) && !old.files.contains_key(path) {
            return Ok(writes);
        }
        if old.files.contains_key(path) != target.contains_key(&shadow)
            || (target.contains_key(&shadow) && !target.contains_key(path))
        {
            return Err(Error::Unavailable(
                "此版本的译稿或对齐记录不完整，请选择其他版本".into(),
            ));
        }
        if current.get(&shadow) != target.get(&shadow) {
            writes.push(self.write_file(view, target, &catalog, &shadow)?);
        }
        if table.files.get(path) != old.files.get(path)
            || table.groups.get(path) != old.groups.get(path)
        {
            table.restore(&old, path)?;
            let mut write = self.write_file(view, target, &catalog, ALIGN)?;
            if table.files.is_empty() {
                write.file = None;
            } else if table != old {
                write.file = Some(File {
                    bytes: serde_json::to_vec(&table)?,
                    executable: false,
                });
            }
            writes.push(write);
        }
        // Equal text may still have different block identities after a delete and reinsert.
        if !writes.is_empty() && target.contains_key(&shadow) {
            for p in [path, &shadow] {
                if !writes.iter().any(|w| w.path == p) {
                    writes.push(self.write_file(view, target, &catalog, p)?);
                }
            }
        }
        Ok(writes)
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
