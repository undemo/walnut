use crate::{CancelToken, TexError, command::run};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, path::Path};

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

pub fn inspect(build: &Path, cancel: &CancelToken) -> Result<Vec<PageRef>, TexError> {
    run(
        "mutool",
        &["draw", "-q", "-F", "svg", "-o", "page-%d.svg", "main.pdf"],
        build,
        cancel,
    )?;
    let mut pages = Vec::new();
    for index in 1.. {
        cancel.check()?;
        let path = build.join(format!("page-{index}.svg"));
        if !path.exists() {
            break;
        }
        let svg = fs::read_to_string(&path)?;
        let hash = format!("{:x}", Sha256::digest(svg.as_bytes()));
        pages.push(PageRef {
            index,
            hash,
            width: dimension(&svg, "width")?,
            height: dimension(&svg, "height")?,
        });
        fs::remove_file(path)?;
    }
    Ok(pages)
}

pub fn render(build: &Path, index: usize, scale: f64) -> Result<Vec<u8>, TexError> {
    let png = tempfile::Builder::new().suffix(".png").tempfile()?;
    run(
        "mutool",
        &[
            "draw",
            "-q",
            "-F",
            "png",
            "-r",
            &(72.0 * scale).to_string(),
            "-o",
            &png.path().to_string_lossy(),
            "main.pdf",
            &index.to_string(),
        ],
        build,
        &CancelToken::default(),
    )?;
    Ok(fs::read(png.path())?)
}
