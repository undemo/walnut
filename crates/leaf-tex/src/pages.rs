use crate::{CancelToken, TexError, command::run};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{collections::HashMap, fs, path::Path};

#[derive(Clone, Serialize)]
pub struct PageRef {
    pub index: usize,
    pub width: f64,
    pub height: f64,
    pub hash: String,
}

fn dimension(svg: &str, name: &str) -> Result<f64, TexError> {
    svg.split_once(&format!(" {name}=\""))
        .and_then(|(_, tail)| tail.split('"').next())
        .and_then(|value| value.trim_end_matches("pt").parse().ok())
        .ok_or_else(|| TexError::Render(format!("missing SVG {name}")))
}

type PageKeys = HashMap<String, String>;

fn pixel_key(
    build: &Path,
    captures: &Path,
    index: usize,
    dpi: u16,
    cancel: &CancelToken,
) -> Result<String, TexError> {
    run(
        "mutool",
        &[
            "draw",
            "-q",
            "-r",
            &dpi.to_string(),
            "-F",
            "ppm",
            "-o",
            "identity.ppm",
            "main.pdf",
            &index.to_string(),
        ],
        build,
        cancel,
    )?;
    let path = build.join("identity.ppm");
    let rgb = image::open(&path)
        .map_err(|e| TexError::Render(e.to_string()))?
        .into_rgb8();

    let mut hasher = xxhash_rust::xxh3::Xxh3::new();
    hasher.update(&rgb.width().to_be_bytes());
    hasher.update(&rgb.height().to_be_bytes());
    hasher.update(rgb.as_raw());
    let key = format!("{:032x}", hasher.digest128());
    fs::rename(path, captures.join(&key))?;
    Ok(key)
}

pub fn inspect(
    build: &Path,
    captures: &Path,
    previous: &PageKeys,
    dpi: u16,
    cancel: &CancelToken,
) -> Result<(Vec<PageRef>, PageKeys), TexError> {
    run(
        "mutool",
        &["draw", "-q", "-F", "svg", "-o", "page-%d.svg", "main.pdf"],
        build,
        cancel,
    )?;
    let mut pages = Vec::new();
    let mut keys = PageKeys::new();
    for index in 1.. {
        cancel.check()?;
        let path = build.join(format!("page-{index}.svg"));
        if !path.exists() {
            break;
        }
        let svg = fs::read_to_string(&path)?;
        let vector = format!("{:x}", Sha256::digest(svg.as_bytes()));
        let hash = match previous.get(&vector).or_else(|| keys.get(&vector)) {
            Some(key) => key.clone(),
            None => pixel_key(build, captures, index, dpi, cancel)?,
        };
        keys.insert(vector, hash.clone());
        pages.push(PageRef {
            index,
            hash,
            width: dimension(&svg, "width")?,
            height: dimension(&svg, "height")?,
        });
        fs::remove_file(path)?;
    }
    Ok((pages, keys))
}
