use super::{Entry, Error};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{BufReader, BufWriter, Write},
    path::Path,
};
#[derive(Clone, Serialize, Deserialize)]
pub struct Catalog {
    version: u32,
    pub files: BTreeMap<String, Vec<Entry>>,
}
impl Default for Catalog {
    fn default() -> Self {
        Self {
            version: 1,
            files: BTreeMap::new(),
        }
    }
}
impl Catalog {
    /// # Errors
    /// Returns malformed, unsupported, or unreadable catalogs to the caller.
    pub fn load(root: &Path) -> Result<Self, Error> {
        let f = match fs::File::open(root.join(".leaf/blocks.json")) {
            Ok(f) => f,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Self::default()),
            Err(e) => return Err(e.into()),
        };
        let result: Self = serde_json::from_reader(BufReader::new(f))?;
        if result.version != 1 {
            return Err(Error::Catalog(result.version));
        }
        Ok(result)
    }
    /// # Errors
    /// Reports write errors before replacing the last complete catalog.
    pub fn save(&self, root: &Path) -> Result<(), Error> {
        let dir = root.join(".leaf");
        fs::create_dir_all(&dir)?;
        let mut file = tempfile::NamedTempFile::new_in(&dir)?;
        let mut writer = BufWriter::new(file.as_file_mut());
        serde_json::to_writer(&mut writer, self)?;
        writer.flush()?;
        drop(writer);
        file.as_file().sync_all()?;
        file.persist(dir.join("blocks.json")).map_err(|e| e.error)?;
        #[cfg(unix)]
        fs::File::open(dir)?.sync_all()?;
        Ok(())
    }
}
