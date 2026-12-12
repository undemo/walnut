//! Each session owns its sources and auxiliary files, including after promotion.
use crate::TexError;
use std::collections::BTreeMap;
use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};
use tempfile::{NamedTempFile, TempDir};

pub(super) struct Project {
    pub(super) dir: std::sync::Arc<TempDir>,
    origin: PathBuf,
    pub(super) edits: BTreeMap<String, String>,
}

fn relative(name: &Path) -> Result<(), TexError> {
    if name.as_os_str().is_empty()
        || name
            .components()
            .any(|c| !matches!(c, Component::Normal(_)))
    {
        return Err(TexError::Live("expected relative project path".into()));
    }
    Ok(())
}

fn copy_dir(
    origin: &Path,
    source: &Path,
    dest: &Path,
    parents: &mut Vec<PathBuf>,
) -> Result<(), TexError> {
    let real = source.canonicalize()?;
    if !real.starts_with(origin) || parents.contains(&real) {
        return Err(TexError::Live(format!(
            "invalid project directory {}",
            source.display()
        )));
    }
    parents.push(real);
    fs::create_dir_all(dest)?;
    for entry in fs::read_dir(source)? {
        let entry = entry?;
        if matches!(entry.file_name().to_str(), Some(".git" | ".leaf")) {
            continue;
        }
        let child = entry.path().canonicalize()?;
        if !child.starts_with(origin) {
            return Err(TexError::Live("link outside project".into()));
        }
        let target = dest.join(entry.file_name());
        if child.is_dir() {
            copy_dir(origin, &child, &target, parents)?;
        } else if child.is_file() {
            fs::copy(child, target)?;
        }
    }
    parents.pop();
    Ok(())
}

impl Project {
    pub(super) fn new(root: &Path) -> Result<Self, TexError> {
        let origin = root.canonicalize()?;
        let dir = tempfile::tempdir()?;
        copy_dir(&origin, &origin, dir.path(), &mut Vec::new())?;
        Ok(Self {
            dir: std::sync::Arc::new(dir),
            origin,
            edits: BTreeMap::new(),
        })
    }

    pub(super) fn fork(&self) -> Result<Self, TexError> {
        let mut project = Self::new(self.dir.path())?;
        project.origin.clone_from(&self.origin);
        for (path, text) in &self.edits {
            project.write(path, text.as_bytes())?;
        }
        Ok(project)
    }

    pub(super) fn write(&self, path: &str, bytes: &[u8]) -> Result<(), TexError> {
        let name = Path::new(path);
        relative(name)?;
        let target = self.dir.path().join(name);
        let parent = target
            .parent()
            .ok_or_else(|| TexError::Live("missing project directory".into()))?;
        fs::create_dir_all(parent)?;
        let mut next = NamedTempFile::new_in(parent)?;
        next.write_all(bytes)?;
        next.persist(target).map_err(|e| e.error)?;
        Ok(())
    }

    pub(super) fn refresh(&self, path: &str) -> Result<(), TexError> {
        relative(Path::new(path))?;
        let target = self.origin.join(path);
        match target.canonicalize() {
            Ok(real) if real.starts_with(&self.origin) => self.write(path, &fs::read(real)?),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let old = self.dir.path().join(path);
                if old.is_file() {
                    fs::remove_file(old)?;
                }
                Ok(())
            }
            _ => Err(TexError::Live("external file outside project".into())),
        }
    }

    pub(super) fn text(&self, path: &str) -> Result<String, TexError> {
        relative(Path::new(path))?;
        match self.edits.get(path) {
            Some(text) => Ok(text.clone()),
            None => Ok(fs::read_to_string(self.dir.path().join(path))?),
        }
    }

    pub(super) fn saved_text(&self, path: &str) -> Result<Option<String>, TexError> {
        relative(Path::new(path))?;
        let extensions = ["tex", "bib", "sty", "cls", "txt"];
        if !Path::new(path).extension().is_some_and(|ext| {
            extensions
                .iter()
                .any(|known| ext.eq_ignore_ascii_case(known))
        }) {
            return Ok(None);
        }
        match self.origin.join(path).canonicalize() {
            Ok(real) if real.starts_with(&self.origin) => Ok(Some(fs::read_to_string(real)?)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            _ => Err(TexError::Live("external file outside project".into())),
        }
    }

    pub(super) fn flush(&mut self) -> Result<(), TexError> {
        for (path, text) in &self.edits {
            self.write(path, text.as_bytes())?;
        }
        self.edits.clear();
        Ok(())
    }
}
