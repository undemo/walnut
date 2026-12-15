use crate::{CATALOG, Error, History, LIMIT, Result, Scan, scan::managed};
use gix::{ObjectId, bstr::ByteSlice, objs::tree::EntryKind};
use leaf_blocks::Catalog;
use std::{collections::BTreeMap, fs, io::Read};

use crate::scan::Stamp;

pub(crate) type Cache = BTreeMap<String, (Stamp, ObjectId)>;
pub(crate) type Files = BTreeMap<String, (ObjectId, EntryKind)>;

/// Only unsaved files override their on-disk representation.
#[derive(Default)]
pub struct Overlay {
    pub unsaved: BTreeMap<String, Vec<u8>>,
    pub catalog: Option<Catalog>,
}

/// An immutable tree derived from one validated scan and the matching block catalog.
#[derive(Clone)]
pub struct View {
    pub(crate) scan: Scan,
    pub tree: ObjectId,
    pub(crate) excluded_source: bool,
}

impl History {
    pub(crate) fn tree_files(&self, id: ObjectId) -> Result<Files> {
        let mut files = Files::new();
        for entry in self.repo.find_tree(id)?.traverse().breadthfirst.files()? {
            let path = entry.filepath.to_str().map_err(|_| Error::Invalid)?;
            if !entry.mode.is_tree() {
                files.insert(path.to_owned(), (entry.oid, entry.mode.kind()));
            }
        }
        Ok(files)
    }

    pub(crate) fn commit_files(&self, id: Option<ObjectId>) -> Result<Files> {
        match id {
            Some(id) => self.tree_files(self.repo.find_commit(id)?.tree_id()?.detach()),
            None => Ok(Files::new()),
        }
    }

    /// Write objects without moving references. Recheck disk inputs before returning.
    /// # Errors
    /// Rejects mixed revisions, invalid paths and inaccessible files.
    pub fn capture(&self, mut scan: Scan, mut overlay: Overlay) -> Result<View> {
        let mut tree = self.repo.empty_tree().edit()?;
        for (path, (id, mode)) in self.commit_files(scan.head)? {
            if !managed(&path) {
                tree.upsert(path, mode, id)?;
            }
        }
        let in_memory = overlay.catalog.is_some();
        let excluded_source = self.catalog(&mut scan, &mut overlay)?;
        let mut cache = Cache::new();
        for (path, stamp) in &scan.files {
            if scan.oversized.contains(path) {
                continue;
            }
            let oid = if let Some(bytes) = overlay.unsaved.remove(path) {
                if bytes.len() as u64 > LIMIT {
                    scan.oversized.insert(path.clone());
                    continue;
                }
                self.repo.write_blob(bytes)?.detach()
            } else {
                let id = self.disk_blob(path, stamp)?;
                cache.insert(path.clone(), (stamp.clone(), id));
                id
            };
            tree.upsert(path, mode(stamp.executable), oid)?;
        }
        if let Some(bytes) = overlay.unsaved.remove(CATALOG) {
            tree.upsert(CATALOG, EntryKind::Blob, self.repo.write_blob(bytes)?)?;
        }
        let tree = tree.write()?.detach();
        self.check_scan(&mut scan, in_memory)?;
        self.cache.replace(cache);
        Ok(View {
            scan,
            tree,
            excluded_source,
        })
    }

    fn disk_blob(&self, path: &str, stamp: &Stamp) -> Result<ObjectId> {
        if let Some((saved, id)) = self.cache.borrow().get(path)
            && saved == stamp
            && self.repo.has_object(id)
        {
            return Ok(*id);
        }
        let full = self.root().join(path);
        if full.canonicalize()? != full || !full.symlink_metadata()?.is_file() {
            return Err(Error::Conflict);
        }
        let file = fs::File::open(full)?;
        #[cfg(unix)]
        let observed = Stamp::from(&file.metadata()?);
        #[cfg(windows)]
        let observed = Stamp::from_file(&file)?;
        if observed != *stamp {
            return Err(Error::Conflict);
        }
        let mut bytes = Vec::new();
        file.take(LIMIT + 1).read_to_end(&mut bytes)?;
        if bytes.len() as u64 > LIMIT {
            return Err(Error::Conflict);
        }
        Ok(self.repo.write_blob(bytes)?.detach())
    }

    fn check_scan(&self, scan: &mut Scan, in_memory: bool) -> Result<()> {
        let mut latest = self.scan()?;
        if in_memory {
            scan.files.remove(CATALOG);
            latest.files.remove(CATALOG);
        }
        latest.oversized.extend(
            scan.oversized
                .iter()
                .filter(|p| scan.files.contains_key(*p) || p.as_str() == CATALOG)
                .cloned(),
        );
        if *scan != latest {
            return Err(Error::Conflict);
        }
        Ok(())
    }

    fn catalog(&self, scan: &mut Scan, overlay: &mut Overlay) -> Result<bool> {
        if scan.oversized.contains(CATALOG) {
            return Ok(false);
        }
        let mut catalog = if let Some(c) = overlay.catalog.take() {
            c
        } else if scan.files.contains_key(CATALOG) {
            Catalog::load(self.root())?
        } else {
            return Ok(false);
        };
        let count = catalog.files.len();
        catalog.files.retain(|path, _| {
            scan.files.contains_key(path)
                && overlay
                    .unsaved
                    .get(path)
                    .is_none_or(|v| v.len() as u64 <= LIMIT)
        });
        let bytes = serde_json::to_vec(&catalog)?;
        if bytes.len() as u64 > LIMIT {
            scan.oversized.insert(CATALOG.into());
        } else {
            overlay.unsaved.insert(CATALOG.into(), bytes);
        }
        Ok(catalog.files.len() != count)
    }
}

pub(crate) fn mode(executable: bool) -> EntryKind {
    if executable {
        EntryKind::BlobExecutable
    } else {
        EntryKind::Blob
    }
}
