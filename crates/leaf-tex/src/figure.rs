//! Rasterize a single PDF or standalone drawing with the bundled tools.
use crate::{
    CancelToken, TexError,
    command::{execute, run},
    resources::Resources,
};
use std::{fs, path::Path};

#[derive(Clone, Copy)]
pub enum Figure<'a> {
    Tex { source: &'a str, root: &'a Path },
    Pdf(&'a str),
}

/// Render the first page in an isolated directory, deleted on every exit path.
/// # Errors
/// Returns cancellation, file, TeX or renderer errors.
pub fn render(figure: Figure<'_>, dpi: u32, cancel: &CancelToken) -> Result<Vec<u8>, TexError> {
    cancel.check()?;
    let temp = tempfile::Builder::new()
        .prefix(&format!("walnut-tex2word-{}-", std::process::id()))
        .tempdir()?;
    let dir = temp.path();
    let pdf = match figure {
        Figure::Tex { source, root } => {
            let resources = Resources::open()?;
            fs::write(dir.join("figure.tex"), source)?;
            execute(
                "tectonic",
                &[
                    "--only-cached",
                    "-b",
                    &resources.bundle,
                    "-Z",
                    &format!("search-path={}", root.display()),
                    "figure.tex",
                ],
                dir,
                cancel,
                false,
                Some(&resources),
            )?;
            "figure.pdf"
        }
        Figure::Pdf(path) => path,
    };
    run(
        "mutool",
        &[
            "draw",
            "-q",
            "-r",
            &dpi.to_string(),
            "-F",
            "png",
            "-o",
            "figure.png",
            pdf,
            "1",
        ],
        dir,
        cancel,
    )?;
    Ok(fs::read(dir.join("figure.png"))?)
}
