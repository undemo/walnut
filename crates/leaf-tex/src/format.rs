use crate::{CancelToken, TexError, command::execute, resources::Resources};
use sha2::{Digest, Sha256};
use std::{
    fs,
    path::{Path, PathBuf},
};

const BOUNDARY: &str = "% leaf-format-boundary\n";
const SEED: &str = r"\catcode123=1 \catcode125=2
\let\originaldump\dump
\def\dump{\input prefix.tex \originaldump}
\catcode123=12 \catcode125=12
\input xelatex.ini
";

fn cache_path(prefix: &str, resources: &Resources) -> PathBuf {
    let cache = resources.dir.join("formats");
    let mut digest = Sha256::new();
    digest.update(SEED);
    digest.update(prefix);
    cache.join(format!("{:x}.fmt", digest.finalize()))
}

fn save(
    prefix: &str,
    resources: &Resources,
    path: &Path,
    cancel: &CancelToken,
) -> Result<(), TexError> {
    let cache = resources.dir.join("formats");
    fs::create_dir_all(&cache)?;
    let temp = tempfile::tempdir_in(cache)?;
    fs::write(temp.path().join("prefix.tex"), prefix)?;
    fs::write(temp.path().join("seed.tex"), SEED)?;
    execute(
        "tectonic",
        &[
            "--only-cached",
            "-b",
            &resources.bundle,
            "--outfmt",
            "fmt",
            "--makefile-rules",
            "prefix.deps",
            "seed.tex",
        ],
        temp.path(),
        cancel,
        false,
        Some(resources),
    )?;
    fs::rename(temp.path().join("prefix.deps"), path.with_extension("deps"))?;
    fs::rename(temp.path().join("seed.fmt"), path)?;
    Ok(())
}

pub fn compile(
    source: &str,
    root: &Path,
    build: &Path,
    locations: bool,
    cancel: &CancelToken,
) -> Result<(String, Vec<String>), TexError> {
    let search = format!("search-path={}", root.display());
    let resources = Resources::open()?;
    let mut args = vec![
        "--only-cached",
        "-b",
        resources.bundle.as_str(),
        "-Z",
        &search,
        "--makefile-rules",
        "main.deps",
    ];
    let mut inputs = Vec::new();
    let mut body = source.to_owned();
    let mut prepare = None;
    if let Some((prefix, rest)) = source.split_once(BOUNDARY)
        && fs::read_dir(build)?.next().is_none()
    {
        let fmt = cache_path(prefix, &resources);
        if fmt.exists() && fmt.with_extension("deps").exists() {
            dependencies(&fmt.with_extension("deps"), root, &mut inputs)?;
            #[cfg(unix)]
            std::os::unix::fs::symlink(fmt, build.join("leaf.fmt"))?;
            #[cfg(windows)]
            fs::copy(fmt, build.join("leaf.fmt"))?;
            args.extend(["-f", "leaf.fmt"]);
            // Preserve original line numbers for diagnostics in main.tex.
            body = "\n".repeat(prefix.lines().count() + 1) + rest;
        } else {
            prepare = Some((prefix, fmt));
        }
    }
    fs::write(build.join("main.tex"), body)?;
    if locations {
        args.push("--synctex");
    }
    args.extend(["--keep-logs", "--keep-intermediates", "main.tex"]);
    let mut run = execute("tectonic", &args, build, cancel, false, Some(&resources));
    if let Ok(log) | Err(TexError::Compiler(log)) = &mut run
        && let Ok(blg) = fs::read_to_string(build.join("main.blg"))
    {
        for line in blg.lines().filter(|line| {
            line.starts_with("I couldn't open style file ")
                || (line.contains("ERROR")
                    && [".bst", ".bbx", ".cbx"]
                        .iter()
                        .any(|ext| line.contains(ext)))
        }) {
            log.push_str("\nwarning: main.tex:1: ");
            log.push_str(line);
        }
    }
    let log = run?;
    dependencies(&build.join("main.deps"), root, &mut inputs)?;
    // Avoid building a format for each intermediate tree while resolving missing inputs.
    if let Some((prefix, path)) = prepare
        && let Err(error) = save(prefix, &resources, &path, cancel)
        && !matches!(error, TexError::Compiler(_))
    {
        return Err(error);
    }
    Ok((log, inputs))
}

// Tectonic lists one prerequisite per continuation line. A local file shadows the bundle.
fn dependencies(file: &Path, root: &Path, inputs: &mut Vec<String>) -> std::io::Result<()> {
    for line in fs::read_to_string(file)?.lines().skip(1) {
        let name = line.trim_end_matches('\\').trim();
        if !name.contains(['/', '\\']) && !root.join(name).is_file() {
            inputs.push(name.to_owned());
        }
    }
    Ok(())
}
