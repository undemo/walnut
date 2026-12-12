//! Find the sheets that can contribute to a source-line query before building their geometry.
use crate::{
    Index,
    parse::{self, Error},
};
use std::{
    collections::{BTreeMap, BTreeSet},
    path::Path,
};

pub(super) fn lines(
    text: &str,
    root: &Path,
    path: &str,
    lines: &BTreeSet<usize>,
) -> Result<Index, Error> {
    let paths = BTreeSet::from([path.to_owned()]);
    let mut files = BTreeMap::new();
    let mut mentions = BTreeSet::new();
    let mut page = None;
    for record in text.lines() {
        if let Some(input) = record.strip_prefix("Input:") {
            parse::input(input, root, &paths, &mut files)?;
        } else if let Some(num) = record.strip_prefix('{') {
            page = Some(num.parse::<usize>().map_err(|_| Error::Format)?);
        } else if record.starts_with('}') {
            page = None;
        } else if let Some(page) = page
            && let Some(tag) = source_tag(record, lines)
        {
            mentions.insert((page, tag));
        }
    }
    let sheets: BTreeSet<_> = mentions
        .into_iter()
        .filter_map(|(p, tag)| files.contains_key(&tag).then_some(p))
        .collect();
    parse::parse(text, root, &paths, |p| sheets.contains(&p))
}

fn source_tag(record: &str, lines: &BTreeSet<usize>) -> Option<u32> {
    let (_, fields) = record.split_at_checked(1)?;
    let source = fields.split_once(':')?.0;
    let (tag, position) = source.split_once(',')?;
    let row = position.split(',').next()?.parse::<usize>().ok()?;
    lines.contains(&row).then(|| tag.parse().ok()).flatten()
}
