use crate::{Cancellation, blocking, engine_error, failure};
use leaf_tex::figure;
use napi::{Result, bindgen_prelude::Buffer};
use napi_derive::napi;
use std::path::PathBuf;
use tex2word::{
    ConvertOptions, convert_source,
    ir::{
        project::{Figure, Project},
        pyos::{self, Errors},
    },
};

#[napi]
pub async fn export_word(root: String, cancel: &Cancellation) -> Result<Buffer> {
    let token = cancel.inner.clone();
    blocking(move || {
        let path = PathBuf::from(&root);
        let render_token = token.clone();
        let check = token.clone();
        let project = Project {
            root: path.canonicalize().map_err(failure)?,
            render: Box::new(move |input, dpi| {
                let figure = match input {
                    Figure::Tex(source) => figure::Figure::Tex {
                        source,
                        root: &path,
                    },
                    Figure::Pdf(pdf) => figure::Figure::Pdf(pdf),
                };
                figure::render(figure, dpi, &render_token).ok()
            }),
            cancelled: Box::new(move || check.check().is_err()),
        };
        // The converter resolves includes with forward slashes on all platforms.
        let base = if cfg!(windows) {
            root.replace('\\', "/")
        } else {
            root
        };
        let options = ConvertOptions {
            embed_manifest: false,
            ..ConvertOptions::default()
        };
        let result = project.run(|| {
            let source = pyos::read_text(&format!("{base}/main.tex"), Errors::Strict)?;
            convert_source(&source, &base, &options)
        });
        token.check().map_err(engine_error)?;
        Ok(result.map_err(failure)?.docx.into())
    })
    .await
}
