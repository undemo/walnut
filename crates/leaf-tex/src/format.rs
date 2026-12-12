use crate::{CancelToken, TexError, command::run};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub const BUNDLE: &str = "/cache/leaf-p1-bundle";
const BOUNDARY: &str = "% leaf-format-boundary\n";
const SEED: &str = r"\catcode123=1 \catcode125=2
\let\originaldump\dump
\def\dump{\input prefix.tex \originaldump}
\catcode123=12 \catcode125=12
\input xelatex.ini
";

fn cached(prefix: &str, cancel: &CancelToken) -> Result<PathBuf, TexError> {
    let cache =
        PathBuf::from(std::env::var_os("XDG_CACHE_HOME").unwrap_or_else(|| "/cache".into()))
            .join("leaf-p1-formats");
    fs::create_dir_all(&cache)?;
    let mut digest = Sha256::new();
    digest.update(fs::read(Path::new(BUNDLE).join("SHA256SUM"))?);
    digest.update(SEED);
    digest.update(prefix);
    let path = cache.join(format!("{:x}.fmt", digest.finalize()));
    if !path.exists() {
        let temp = tempfile::tempdir_in(cache)?;
        fs::write(temp.path().join("prefix.tex"), prefix)?;
        fs::write(temp.path().join("seed.tex"), SEED)?;
        run(
            "tectonic",
            &["-b", BUNDLE, "--outfmt", "fmt", "seed.tex"],
            temp.path(),
            cancel,
        )?;
        fs::rename(temp.path().join("seed.fmt"), &path)?;
    }
    Ok(path)
}

pub fn compile(
    source: &str,
    root: &Path,
    build: &Path,
    locations: bool,
    cancel: &CancelToken,
) -> Result<String, TexError> {
    let search = format!("search-path={}", root.display());
    let mut args = vec!["-b", BUNDLE, "-Z", &search];
    let mut body = source.to_owned();
    if let Some((prefix, rest)) = source.split_once(BOUNDARY) {
        match cached(prefix, cancel) {
            Ok(fmt) => {
                std::os::unix::fs::symlink(fmt, build.join("leaf.fmt"))?;
                args.extend(["-f", "leaf.fmt"]);
                // Preserve original line numbers for diagnostics in main.tex.
                body = "\n".repeat(prefix.lines().count() + 1) + rest;
            }
            Err(TexError::Compiler(_)) => {}
            Err(error) => return Err(error),
        }
    }
    fs::write(build.join("main.tex"), body)?;
    if locations {
        args.push("--synctex");
    }
    args.extend(["--keep-logs", "--keep-intermediates", "main.tex"]);
    run("tectonic", &args, build, cancel)
}
