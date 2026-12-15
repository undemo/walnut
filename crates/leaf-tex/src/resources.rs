//! A running typesetter and its delayed XDV conversion share one immutable file index.
use crate::TexError;
use serde::Deserialize;
use std::path::Path;
use std::{fs, io, path::PathBuf, process::Command};

/// User-approved font aliases exist only in the engine's private working directory.
pub(crate) fn font_files(files: &[(String, String)], root: &Path, dest: &Path) -> io::Result<()> {
    for (name, text) in files {
        if Path::new(name).file_name().and_then(|s| s.to_str()) == Some(name)
            && !root.join(name).exists()
        {
            fs::write(dest.join(name), text)?;
        }
    }
    Ok(())
}

#[derive(Deserialize)]
struct Current {
    view: String,
    bundle: String,
}

pub(crate) struct Resources {
    pub(crate) dir: PathBuf,
    pub(crate) bundle: String,
    reader: PathBuf,
}

impl Resources {
    pub(crate) fn open() -> Result<Self, TexError> {
        let root =
            PathBuf::from(std::env::var_os("XDG_CACHE_HOME").unwrap_or_else(|| "/cache".into()))
                .join("walnut-tex/2026");
        let pointer = root.join("current.json");
        loop {
            let bytes = fs::read(&pointer)?;
            let current: Current = serde_json::from_slice(&bytes)?;
            let dir = root.join(current.view);
            // Removing an empty readers directory and creating a lease in it are mutually exclusive.
            match tempfile::NamedTempFile::new_in(dir.join("readers")) {
                Ok(lease) => {
                    return Ok(Self {
                        dir,
                        bundle: current.bundle,
                        reader: lease.into_temp_path().keep().map_err(|e| e.error)?,
                    });
                }
                Err(e) if e.kind() == io::ErrorKind::NotFound && fs::read(&pointer)? != bytes => {}
                Err(e) => return Err(e.into()),
            }
        }
    }

    pub(crate) fn configure(&self, command: &mut Command) {
        command
            .env("TEXMFCNF", &self.dir)
            .env("TEXMF", &self.dir)
            .env("TEXMFDBS", &self.dir);
    }
}

impl Drop for Resources {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.reader);
        if self.dir.join("retired").exists() && fs::remove_dir(self.dir.join("readers")).is_ok() {
            let _ = fs::remove_dir_all(&self.dir);
        }
    }
}
