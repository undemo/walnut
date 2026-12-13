//! Workspace index and immutable text/identity pairs shared by native query workers.
use super::{Catalog, Document, Error};
use leaf_core::{TextRange, block::Block};
use std::{
    collections::BTreeMap,
    path::{Path, PathBuf},
    sync::Arc,
};

pub struct Snapshot {
    pub source: String,
    pub blocks: Vec<Block>,
}
struct File {
    document: Document,
    snapshot: Arc<Snapshot>,
}
pub struct Library {
    root: PathBuf,
    files: BTreeMap<String, File>,
    catalog: Catalog,
}
impl Library {
    /// # Errors
    /// Reports a corrupt or unreadable persisted catalog.
    pub fn open(root: &Path) -> Result<Self, Error> {
        Ok(Self {
            root: root.into(),
            files: BTreeMap::new(),
            catalog: Catalog::load(root)?,
        })
    }
    /// # Errors
    /// Reports parse failure. Common prefix and suffix preserve exact edit coordinates.
    pub fn update(&mut self, path: &str, text: &str) -> Result<(), Error> {
        if let Some(file) = self.files.get_mut(path) {
            let old = file.document.source();
            if old == text {
                return Ok(());
            }
            let prefix = old
                .chars()
                .zip(text.chars())
                .take_while(|(a, b)| a == b)
                .map(|(a, _)| a.len_utf8())
                .sum();
            let suffix: usize = old[prefix..]
                .chars()
                .rev()
                .zip(text[prefix..].chars().rev())
                .take_while(|(a, b)| a == b)
                .map(|(a, _)| a.len_utf8())
                .sum();
            file.document.replace(
                TextRange {
                    from: prefix,
                    to: old.len() - suffix,
                },
                &text[prefix..text.len() - suffix],
            )?;
            file.snapshot = snapshot(&file.document);
        } else {
            let old = self.catalog.files.get(path).map_or(&[][..], Vec::as_slice);
            let document = Document::open(path, text.into(), old)?;
            self.files.insert(
                path.into(),
                File {
                    snapshot: snapshot(&document),
                    document,
                },
            );
        }
        Ok(())
    }
    /// # Errors
    /// Reports an unknown file, invalid edit, or mismatched final snapshot.
    pub fn edit(
        &mut self,
        path: &str,
        text: &str,
        replacements: &[(TextRange, &str)],
    ) -> Result<(), Error> {
        let file = self.files.get_mut(path).ok_or(Error::InvalidEdit)?;
        file.document.replace_all(replacements, Some(text))?;
        file.snapshot = snapshot(&file.document);
        Ok(())
    }
    /// Freeze identities from the current source revisions, including unsaved edits.
    #[must_use]
    pub fn catalog(&self) -> Catalog {
        let mut catalog = Catalog::default();
        catalog.files = self
            .files
            .iter()
            .map(|(p, f)| (p.clone(), f.document.entries().to_vec()))
            .collect();
        catalog
    }

    /// Restore identities only for the file whose source is being replaced.
    /// # Errors
    /// Fails if the source cannot be parsed.
    pub fn restore(
        &mut self,
        path: &str,
        text: &str,
        entries: Vec<super::Entry>,
    ) -> Result<(), Error> {
        self.files.remove(path);
        self.catalog.files.insert(path.into(), entries);
        self.update(path, text)
    }
    pub fn retain(&mut self, paths: &std::collections::BTreeSet<String>) {
        self.catalog.files.retain(|p, _| paths.contains(p));
    }
    /// Seed reconciliation at a new path with the last live source identities.
    pub fn move_entries(&mut self, from: &str, to: &str) {
        if let Some(file) = self.files.get(from) {
            let mut entries = file.document.entries().to_vec();
            for entry in &mut entries {
                to.clone_into(&mut entry.block.path);
            }
            self.catalog.files.insert(to.into(), entries);
        }
    }
    pub fn remove(&mut self, path: &str) {
        self.files.remove(path);
        self.catalog.files.remove(path);
    }
    /// Persist only files whose matching source revision has reached disk.
    /// # Errors
    /// Reports atomic catalog write failures.
    pub fn save(&mut self, paths: &[String]) -> Result<(), Error> {
        for path in paths {
            if let Some(file) = self.files.get(path) {
                self.catalog
                    .files
                    .insert(path.clone(), file.document.entries().to_vec());
            }
        }
        self.catalog.save(&self.root)
    }
    #[must_use]
    pub fn get(&self, path: &str) -> Option<Arc<Snapshot>> {
        Some(Arc::clone(&self.files.get(path)?.snapshot))
    }
    #[must_use]
    pub fn snapshots(&self) -> Vec<(String, Arc<Snapshot>)> {
        self.files
            .iter()
            .map(|(p, f)| (p.clone(), Arc::clone(&f.snapshot)))
            .collect()
    }
}
fn snapshot(doc: &Document) -> Arc<Snapshot> {
    Arc::new(Snapshot {
        source: doc.source().into(),
        blocks: doc.entries().iter().map(|e| e.block.clone()).collect(),
    })
}
