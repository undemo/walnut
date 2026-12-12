use super::LocationError;
use crate::{CancelToken, command};
use leaf_synctex::{Index, Transform};
use std::{fs, path::Path};

pub(super) fn apply(
    pdf: &Path,
    index: &mut Index,
    live: bool,
    cancel: &CancelToken,
) -> Result<Vec<(f64, f64)>, LocationError> {
    let dir = tempfile::tempdir()?;
    let script = dir.path().join("geometry.js");
    fs::write(&script, include_str!("page-geometry.js"))?;
    let output = command::background(
        "mutool",
        &[
            "run",
            script.to_str().ok_or(LocationError::Geometry)?,
            pdf.to_str().ok_or(LocationError::Geometry)?,
        ],
        dir.path(),
        cancel,
    )?;
    parse(&output, index, live)
}
fn parse(output: &str, index: &mut Index, live: bool) -> Result<Vec<(f64, f64)>, LocationError> {
    output
        .lines()
        .filter(|s| s.starts_with('['))
        .enumerate()
        .map(|(i, line)| {
            let (media, matrix, bounds): ([f64; 4], [f64; 6], [f64; 4]) =
                serde_json::from_str(line).map_err(|_| LocationError::Geometry)?;
            let transform = Transform::from_pdf(media, matrix).ok_or(LocationError::Geometry)?;
            let width = bounds[2] - bounds[0];
            let height = bounds[3] - bounds[1];
            if live
                && (!transform.identity()
                    || (width - (media[2] - media[0])).abs() > 0.02
                    || (height - (media[3] - media[1])).abs() > 0.02)
            {
                return Err(LocationError::Geometry);
            }
            index.set_transform(i + 1, transform);
            Ok((width, height))
        })
        .collect()
}
